import {
  benchmarkStateMachineAliases,
  cleanupStateMachineManifest,
  createStateMachineDeploymentPlan,
  deployStateMachine,
  executeStateMachine,
  importStateMachineDefinition,
  preflightStateMachinePlan,
  StateMachineDeploymentError,
  type StateMachineClients,
} from "../src/aws/state-machine-deployer";
import { parseStateMachineDefinition } from "../src/aws/step-functions";

function clients(overrides: Partial<StateMachineClients> = {}): StateMachineClients {
  return {
    exists: async () => false,
    getDefinition: async () => ({
      name: "imported",
      definition: JSON.stringify(definition),
    }),
    create: async () => ({
      stateMachineArn: "arn:aws:states:us-east-1:123456789012:stateMachine:optimized",
      versionArn: "arn:aws:states:us-east-1:123456789012:stateMachine:optimized:1",
    }),
    createAlias: async () => ({
      aliasArn: "arn:aws:states:us-east-1:123456789012:stateMachine:optimized:TEST",
    }),
    startExecution: async () => ({
      executionArn: "arn:aws:states:us-east-1:123456789012:execution:optimized:test",
      startDate: new Date(0),
    }),
    describeExecution: async () => ({
      status: "SUCCEEDED",
      output: JSON.stringify({ ok: true }),
      error: undefined,
      cause: undefined,
      startDate: new Date(0),
      stopDate: new Date(25),
    }),
    deleteAlias: async () => undefined,
    deleteStateMachine: async () => undefined,
    ...overrides,
  };
}

const definition = parseStateMachineDefinition({
  StartAt: "Done",
  States: { Done: { Type: "Succeed" } },
});

describe("state-machine lifecycle", () => {
  const plan = createStateMachineDeploymentPlan({
    sourceName: "checkout",
    definition,
    region: "us-east-1",
    roleArn: "arn:aws:iam::123456789012:role/step-functions",
  });

  it("creates deterministic separate-machine plans", () => {
    expect(plan).toMatchObject({
      action: "create",
      name: "checkout-fusion-optimized",
      aliasName: "TEST",
    });
    expect(plan.definitionSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("preflights names and refuses conflicts", async () => {
    await expect(preflightStateMachinePlan(plan, clients()))
      .resolves.toEqual({ contactsAws: true, readOnly: true, nameAvailable: true });
    await expect(preflightStateMachinePlan(
      plan,
      clients({ exists: async () => true }),
    )).rejects.toThrow("already exists");
  });

  it("imports and parses a read-only state-machine definition", async () => {
    await expect(importStateMachineDefinition(
      "arn:aws:states:us-east-1:123:stateMachine:imported",
      "us-east-1",
      clients(),
    )).resolves.toEqual({ name: "imported", definition });
  });

  it("requires hash approval, creates version, and creates alias", async () => {
    await expect(deployStateMachine(
      plan,
      { approveCreate: false, expectedDefinitionSha256: plan.definitionSha256 },
      clients(),
    )).rejects.toThrow("explicit approval");
    await expect(deployStateMachine(
      plan,
      { approveCreate: true, expectedDefinitionSha256: "bad" },
      clients(),
    )).rejects.toThrow("does not match");
    await expect(deployStateMachine(
      plan,
      { approveCreate: true, expectedDefinitionSha256: plan.definitionSha256 },
      clients(),
    )).resolves.toMatchObject({
      schemaVersion: 1,
      name: "checkout-fusion-optimized",
      region: "us-east-1",
      versionArn: expect.stringMatching(/:1$/),
      aliasArn: expect.stringMatching(/:TEST$/),
    });
  });

  it("executes aliases and reports duration", async () => {
    await expect(executeStateMachine("alias", { value: 1 }, clients()))
      .resolves.toEqual({
        status: "SUCCEEDED",
        output: { ok: true },
        durationMs: 25,
      });
  });

  it("deletes only exact manifest resources after approval", async () => {
    const deleteAlias = jest.fn(async () => undefined);
    const deleteStateMachine = jest.fn(async () => undefined);
    const manifest = await deployStateMachine(
      plan,
      { approveCreate: true, expectedDefinitionSha256: plan.definitionSha256 },
      clients(),
    );
    await expect(cleanupStateMachineManifest(
      manifest,
      { approveDelete: false, expectedDefinitionSha256: manifest.definitionSha256 },
      clients({ deleteAlias, deleteStateMachine }),
    )).rejects.toThrow(StateMachineDeploymentError);
    await cleanupStateMachineManifest(
      manifest,
      { approveDelete: true, expectedDefinitionSha256: manifest.definitionSha256 },
      clients({ deleteAlias, deleteStateMachine }),
    );
    expect(deleteAlias).toHaveBeenCalledWith(manifest.aliasArn);
    expect(deleteStateMachine).toHaveBeenCalledWith(manifest.stateMachineArn);
  });

  it("benchmarks aliases and estimates transition cost", async () => {
    let call = 0;
    const executionClients = clients({
      startExecution: async (aliasArn) => ({
        executionArn: `execution-${call++}`,
        startDate: new Date(0),
      }),
      describeExecution: async (executionArn) => ({
        status: "SUCCEEDED",
        output: JSON.stringify({ ok: true }),
        error: undefined,
        cause: undefined,
        startDate: new Date(0),
        stopDate: new Date(executionArn.endsWith("0") ? 100 : 40),
      }),
    });
    await expect(benchmarkStateMachineAliases({
      sampleCount: 1,
      input: {},
      originalAliasArn: "original",
      optimizedAliasArn: "optimized",
      originalTransitionCount: 3,
      optimizedTransitionCount: 1,
      region: "us-east-1",
    }, executionClients)).resolves.toMatchObject({
      outputsEquivalent: true,
      medianSavingsMs: 60,
      medianImprovementPercent: 60,
      estimatedCostUsdPer1000Executions: {
        original: 0.075,
        optimized: 0.025,
        savings: 0.05,
      },
    });
  });
});
