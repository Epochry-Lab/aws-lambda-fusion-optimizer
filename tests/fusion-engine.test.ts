import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowYaml } from "../src/parser/workflow-parser";

function findGroupIds(source: string): string[][] {
  const graph = new WorkflowGraph(parseWorkflowYaml(source));
  return findFusionGroups(graph).map((group) =>
    group.steps.map((step) => step.id),
  );
}

describe("findFusionGroups", () => {
  it("finds a maximal sequential function chain", () => {
    expect(findGroupIds(`
      name: sequential
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [validate]
        - id: receipt
          function: send-receipt
          executionMs: 30
          dependsOn: [charge]
    `)).toEqual([["validate", "charge", "receipt"]]);
  });

  it("stops before a fan-out to preserve parallelism", () => {
    expect(findGroupIds(`
      name: fanout
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: prepare
          function: prepare-order
          executionMs: 40
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [prepare]
        - id: notify
          function: send-notification
          executionMs: 30
          dependsOn: [prepare]
    `)).toEqual([]);
  });

  it("starts a new group after independent fan-out branches rejoin", () => {
    expect(findGroupIds(`
      name: fanout-and-join
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: prepare
          function: prepare-order
          executionMs: 40
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [prepare]
        - id: notify
          function: send-notification
          executionMs: 30
          dependsOn: [prepare]
        - id: collect
          function: collect-results
          executionMs: 25
          dependsOn: [charge, notify]
        - id: archive
          function: archive-order
          executionMs: 20
          dependsOn: [collect]
    `)).toEqual([["collect", "archive"]]);
  });

  it("does not fuse across conditioned steps", () => {
    expect(findGroupIds(`
      name: conditional
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [validate]
          condition: order.approved
        - id: receipt
          function: send-receipt
          executionMs: 30
          dependsOn: [charge]
    `)).toEqual([]);
  });

  it("estimates cold response time before and after fusion", () => {
    const graph = new WorkflowGraph(parseWorkflowYaml(`
      name: estimated-sequential
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [validate]
        - id: receipt
          function: send-receipt
          executionMs: 30
          dependsOn: [charge]
    `));

    expect(findFusionGroups(graph)[0]).toMatchObject({
      proposedFunctionName:
        "estimated-sequential-validate-receipt-fused",
      selectionReason:
        "Selected because the steps form an unconditional one-to-one chain.",
      originalResponseMs: 495,
      fusedResponseMs: 265,
      estimatedSavingsMs: 230,
      estimatedImprovementPercent: 46.464646464646464,
    });
  });

  it("handles a zero-duration group without dividing by zero", () => {
    const graph = new WorkflowGraph(parseWorkflowYaml(`
      name: zero-duration
      defaults: { coldStartMs: 0, invocationMs: 0 }
      steps:
        - id: first
          function: first-function
          executionMs: 0
        - id: second
          function: second-function
          executionMs: 0
          dependsOn: [first]
    `));

    expect(findFusionGroups(graph)[0]?.estimatedImprovementPercent).toBe(0);
  });

  it("sanitizes and limits proposed Lambda function names", () => {
    const graph = new WorkflowGraph(parseWorkflowYaml(`
      name: workflow with spaces and a very long descriptive name that exceeds limits
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: first step
          function: first-function
          executionMs: 10
        - id: last step
          function: second-function
          executionMs: 10
          dependsOn: [first step]
    `));

    const name = findFusionGroups(graph)[0]?.proposedFunctionName;

    expect(name).toMatch(/^[A-Za-z0-9-_]+$/);
    expect(name?.length).toBeLessThanOrEqual(64);
  });
});
