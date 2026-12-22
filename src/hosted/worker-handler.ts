import type { OptimizationJob } from "./contracts";
import { createHostedRepository, type HostedRepository } from "./repository";
import { optimizeWorkflow } from "../service/optimizer-service";
import { createHash } from "node:crypto";
import {
  CreateFunctionCommand,
  LambdaClient,
  waitUntilFunctionActiveV2,
} from "@aws-sdk/client-lambda";

export interface WorkerEvent {
  readonly action:
    | "ANALYZE"
    | "WAIT_FOR_APPROVAL"
    | "DEPLOY"
    | "COMPLETE"
    | "REJECT"
    | "FAIL"
    | "CLEANUP";
  readonly jobId: string;
  readonly taskToken?: string;
  readonly error?: string;
}

export interface HostedDeploymentClient {
  readonly createFunction: (
    functionName: string,
    zip: Uint8Array,
  ) => Promise<{ arn: string; version: string }>;
  readonly waitUntilActive: (functionName: string) => Promise<void>;
}

export function createHostedWorkerHandler(
  repository: HostedRepository,
  deployment?: {
    readonly client: HostedDeploymentClient;
    readonly artifactKey: string;
    readonly expectedArtifactSha256: string;
  },
) {
  return async (event: WorkerEvent): Promise<OptimizationJob> => {
    const job = await repository.getJob(event.jobId);
    if (job === undefined) throw new Error(`Job not found: ${event.jobId}`);
    switch (event.action) {
      case "ANALYZE": {
        await repository.updateJob(event.jobId, "ANALYZING");
        const workflow = await repository.getJson(job.workflowKey);
        const plan = optimizeWorkflow(workflow, job.minimumImprovementPercent);
        const planKey = `jobs/${job.jobId}/plan.json`;
        await repository.putJson(planKey, plan);
        return repository.updateJob(
          event.jobId,
          "WAITING_FOR_APPROVAL",
          { planKey },
        );
      }
      case "WAIT_FOR_APPROVAL":
        if (event.taskToken === undefined) throw new Error("taskToken is required");
        return repository.updateJob(event.jobId, "WAITING_FOR_APPROVAL", {
          taskToken: event.taskToken,
        });
      case "DEPLOY": {
        if (deployment === undefined) throw new Error("Hosted deployment is not configured");
        const plan = job.planKey === undefined
          ? undefined
          : await repository.getJson(job.planKey) as {
            fusionGroups?: readonly unknown[];
          };
        if (plan?.fusionGroups === undefined || plan.fusionGroups.length === 0) {
          throw new Error("Approved job has no accepted fusion group");
        }
        await repository.updateJob(event.jobId, "DEPLOYING");
        const zip = await repository.getBytes(deployment.artifactKey);
        const actualHash = createHash("sha256").update(zip).digest("hex");
        if (actualHash !== deployment.expectedArtifactSha256) {
          throw new Error("Hosted fused artifact SHA-256 does not match configuration");
        }
        const functionName = createJobFunctionName(event.jobId);
        const created = await deployment.client.createFunction(functionName, zip);
        await deployment.client.waitUntilActive(functionName);
        return repository.updateJob(event.jobId, "DEPLOYED", {
          deployedFunctionName: functionName,
          deployedFunctionArn: created.arn,
          deployedFunctionVersion: created.version,
          deployedArtifactSha256: actualHash,
        });
      }
      case "COMPLETE":
        return repository.updateJob(event.jobId, "COMPLETED");
      case "REJECT":
        return repository.updateJob(event.jobId, "REJECTED");
      case "FAIL":
        return repository.updateJob(event.jobId, "FAILED", {
          error: event.error ?? "Hosted optimizer workflow failed",
        });
      case "CLEANUP":
        return repository.updateJob(event.jobId, "CLEANED");
      default:
        throw new Error("Unsupported worker action");
    }
  };
}

let cachedHandler: ReturnType<typeof createHostedWorkerHandler> | undefined;

export const handler = async (event: WorkerEvent): Promise<OptimizationJob> => {
  const bucketName = required("ARTIFACT_BUCKET");
  const tableName = required("JOBS_TABLE");
  const region = process.env.AWS_REGION;
  const repository = createHostedRepository(
    region === undefined
      ? { bucketName, tableName }
      : { bucketName, tableName, region },
  );
  const lambda = new LambdaClient(region === undefined ? {} : { region });
  cachedHandler ??= createHostedWorkerHandler(repository, {
    artifactKey: required("FUSED_ARTIFACT_KEY"),
    expectedArtifactSha256: required("FUSED_ARTIFACT_SHA256"),
    client: {
      createFunction: async (functionName, zip) => {
        const response = await lambda.send(new CreateFunctionCommand({
          FunctionName: functionName,
          Runtime: "nodejs22.x",
          Architectures: ["arm64"],
          Handler: "index.handler",
          Role: required("FUSED_LAMBDA_ROLE_ARN"),
          Code: { ZipFile: zip },
          MemorySize: 128,
          Timeout: 30,
          Publish: true,
        }));
        if (response.FunctionArn === undefined || response.Version === undefined) {
          throw new Error("CreateFunction response was incomplete");
        }
        return { arn: response.FunctionArn, version: response.Version };
      },
      waitUntilActive: async (functionName) => {
        await waitUntilFunctionActiveV2(
          { client: lambda, maxWaitTime: 300 },
          { FunctionName: functionName },
        );
      },
    },
  });
  return cachedHandler(event);
};

export function createJobFunctionName(jobId: string): string {
  return `lambda-fusion-job-${jobId}`
    .replace(/[^A-Za-z0-9-_]/g, "-")
    .slice(0, 64);
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}
