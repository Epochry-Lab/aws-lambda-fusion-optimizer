import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createLambdaDeploymentPlans,
  DeploymentPlanError,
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
