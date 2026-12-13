import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AwsPreflightError,
  createLambdaDeploymentPlans,
  DeploymentPlanError,
  preflightLambdaDeployment,
  type AwsPreflightClients,
  type LambdaDeploymentPlan,
} from "../src/aws/lambda-deployer";
import { generateFusionHandlers } from "../src/generator/code-generator";
import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowFile } from "../src/parser/workflow-parser";

describe("createLambdaDeploymentPlans", () => {
  let outputDirectory: string;

  beforeEach(async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), "fusion-deployment-"));
  });

  describe("preflightLambdaDeployment", () => {
    const plan: LambdaDeploymentPlan = {
      action: "create",
      functionName: "checkout-fused",
      region: "us-east-1",
      runtime: "nodejs22.x",
      architecture: "arm64",
      roleArn: "arn:aws:iam::123456789012:role/lambda-fusion",
      handler: "index.handler",
      timeoutSeconds: 30,
      memoryMb: 128,
      zipFile: "checkout-fused.zip",
      zipSizeBytes: 100,
      zipSha256: "a".repeat(64),
    };

    function createClients(
      overrides: Partial<AwsPreflightClients> = {},
    ): AwsPreflightClients {
      return {
        getCallerIdentity: async () => ({
          account: "123456789012",
          arn: "arn:aws:iam::123456789012:user/tester",
          userId: "AIDATEST",
        }),
        getRole: async () => ({ arn: plan.roleArn }),
        functionExists: async () => false,
        ...overrides,
      };
    }

    it("verifies identity, role, and create-only name availability", async () => {
      await expect(preflightLambdaDeployment([plan], createClients()))
        .resolves.toEqual({
          contactsAws: true,
          readOnly: true,
          callerIdentity: {
            account: "123456789012",
            arn: "arn:aws:iam::123456789012:user/tester",
            userId: "AIDATEST",
          },
          roleArn: plan.roleArn,
          availableFunctionNames: ["checkout-fused"],
        });
    });

    it("fails strictly when a Lambda function name already exists", async () => {
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({ functionExists: async () => true }),
      )).rejects.toThrow('Lambda function already exists: "checkout-fused"');
    });

    it("wraps AWS credential and permission failures", async () => {
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({
          getCallerIdentity: async () => {
            throw new Error("credential provider failed");
          },
        }),
      )).rejects.toThrow("AWS preflight failed: credential provider failed");
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({
          getCallerIdentity: async () => {
            throw new Error("credential provider failed");
          },
        }),
      )).rejects.toBeInstanceOf(AwsPreflightError);
    });
  });

  afterEach(async () => {
    await rm(outputDirectory, { recursive: true, force: true });
  });

  it("creates a create-only plan with ZIP integrity metadata", async () => {
    const examplesDirectory = join(__dirname, "..", "examples");
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const artifacts = await generateFusionHandlers(
      findFusionGroups(new WorkflowGraph(workflow)),
      examplesDirectory,
      outputDirectory,
      { zip: true },
    );

    const [plan] = await createLambdaDeploymentPlans(
      artifacts,
      workflow.deployment,
    );

    expect(plan).toMatchObject({
      action: "create",
      functionName: "sequential-validate-receipt-fused",
      region: "us-east-1",
      runtime: "nodejs22.x",
      architecture: "arm64",
      roleArn: "arn:aws:iam::123456789012:role/lambda-fusion-example",
      handler: "index.handler",
      timeoutSeconds: 30,
      memoryMb: 128,
    });
    expect(plan?.zipSizeBytes).toBeGreaterThan(0);
    expect(plan?.zipSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("requires deployment settings", async () => {
    await expect(createLambdaDeploymentPlans([], undefined))
      .rejects.toThrow(DeploymentPlanError);
  });
});
