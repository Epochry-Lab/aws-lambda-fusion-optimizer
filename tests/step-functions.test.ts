import {
  analyzeStateMachine,
  canonicalDefinitionHash,
  parseStateMachineDefinition,
  rewriteStateMachine,
  StepFunctionsDefinitionError,
} from "../src/aws/step-functions";

const lambda = (name: string) =>
  `arn:aws:lambda:us-east-1:123456789012:function:${name}`;

describe("Step Functions analysis and rewrite", () => {
  it("finds a safe top-level Lambda chain and preserves its successor", () => {
    const definition = parseStateMachineDefinition({
      StartAt: "Validate",
      States: {
        Validate: { Type: "Task", Resource: lambda("validate"), Next: "Charge" },
        Charge: { Type: "Task", Resource: lambda("charge"), Next: "Receipt" },
        Receipt: { Type: "Task", Resource: lambda("receipt"), Next: "Done" },
        Done: { Type: "Succeed" },
      },
    });

    expect(analyzeStateMachine(definition).fusionCandidates).toEqual([{
      path: "$",
      states: ["Validate", "Charge", "Receipt"],
      lambdaResources: [lambda("validate"), lambda("charge"), lambda("receipt")],
      reason:
        "Consecutive Lambda Task states with default data flow and no retries, catches, or transformations.",
    }]);

    const rewritten = rewriteStateMachine(definition, [{
      path: "$",
      states: ["Validate", "Charge", "Receipt"],
      fusedLambdaArn: lambda("fused"),
    }]);
    expect(rewritten.StartAt).toBe("Validate");
    expect(rewritten.States).toEqual({
      Validate: expect.objectContaining({
        Type: "Task",
        Resource: lambda("fused"),
        Next: "Done",
      }),
      Done: { Type: "Succeed" },
    });
    expect(definition.States).toHaveProperty("Charge");
  });

  it("treats Choice joins and transformed Tasks as fusion boundaries", () => {
    const definition = parseStateMachineDefinition({
      StartAt: "Choose",
      States: {
        Choose: {
          Type: "Choice",
          Choices: [{ Variable: "$.ok", BooleanEquals: true, Next: "A" }],
          Default: "B",
        },
        A: { Type: "Task", Resource: lambda("a"), Next: "Join" },
        B: { Type: "Task", Resource: lambda("b"), Next: "Join" },
        Join: {
          Type: "Task",
          Resource: lambda("join"),
          InputPath: "$.payload",
          Next: "Done",
        },
        Done: { Type: "Succeed" },
      },
    });
    expect(analyzeStateMachine(definition).fusionCandidates).toEqual([]);
  });

  it("recursively finds Map and Parallel branch chains", () => {
    const definition = parseStateMachineDefinition({
      StartAt: "MapWork",
      States: {
        MapWork: {
          Type: "Map",
          ItemProcessor: {
            StartAt: "M1",
            States: {
              M1: { Type: "Task", Resource: lambda("m1"), Next: "M2" },
              M2: { Type: "Task", Resource: lambda("m2"), End: true },
            },
          },
          Next: "ParallelWork",
        },
        ParallelWork: {
          Type: "Parallel",
          Branches: [{
            StartAt: "P1",
            States: {
              P1: { Type: "Task", Resource: lambda("p1"), Next: "P2" },
              P2: { Type: "Task", Resource: lambda("p2"), End: true },
            },
          }],
          End: true,
        },
      },
    });
    expect(analyzeStateMachine(definition).fusionCandidates.map((candidate) => ({
      path: candidate.path,
      states: candidate.states,
    }))).toEqual([
      {
        path: "$.States.MapWork.ItemProcessor",
        states: ["M1", "M2"],
      },
      {
        path: "$.States.ParallelWork.Branches[0]",
        states: ["P1", "P2"],
      },
    ]);
  });

  it("reports unsupported states without rejecting valid ASL structure", () => {
    const definition = parseStateMachineDefinition({
      StartAt: "Custom",
      States: { Custom: { Type: "CustomFutureState", End: true } },
    });
    expect(analyzeStateMachine(definition).unsupportedStates).toEqual([{
      path: "$.States.Custom",
      type: "CustomFutureState",
    }]);
  });

  it("hashes canonical definitions independent of object key order", () => {
    const first = parseStateMachineDefinition({
      StartAt: "Done",
      States: { Done: { Type: "Succeed" } },
      Comment: "same",
    });
    const second = parseStateMachineDefinition({
      Comment: "same",
      States: { Done: { Type: "Succeed" } },
      StartAt: "Done",
    });
    expect(canonicalDefinitionHash(first)).toBe(canonicalDefinitionHash(second));
  });

  it("rejects missing transitions and unsafe rewrites", () => {
    expect(() => parseStateMachineDefinition({
      StartAt: "A",
      States: { A: { Type: "Pass", Next: "Missing" } },
    })).toThrow(StepFunctionsDefinitionError);
    expect(() => parseStateMachineDefinition({
      StartAt: "Choose",
      States: {
        Choose: {
          Type: "Choice",
          Choices: [{ Variable: "$.ok", BooleanEquals: true, Next: "Missing" }],
        },
      },
    })).toThrow("Choices[0].Next references missing state");
    const definition = parseStateMachineDefinition({
      StartAt: "A",
      States: {
        A: { Type: "Task", Resource: lambda("a"), Retry: [], Next: "B" },
        B: { Type: "Task", Resource: lambda("b"), End: true },
      },
    });
    expect(() => rewriteStateMachine(definition, [{
      path: "$",
      states: ["A", "B"],
      fusedLambdaArn: lambda("fused"),
    }])).toThrow("not a currently safe fusion candidate");
  });
});
