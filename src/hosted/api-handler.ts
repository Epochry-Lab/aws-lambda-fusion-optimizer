import { randomUUID } from "node:crypto";
import {
  DeleteFunctionCommand,
  LambdaClient,
  ListFunctionsCommand,
} from "@aws-sdk/client-lambda";
import {
  CloudWatchLogsClient,
  DeleteLogGroupCommand,
  ResourceNotFoundException as LogGroupNotFoundException,
} from "@aws-sdk/client-cloudwatch-logs";
import {
  SendTaskSuccessCommand,
  SFNClient,
  StartExecutionCommand,
} from "@aws-sdk/client-sfn";

import {
  createJobSchema,
  type HttpApiEvent,
  type HttpResponse,
  type OptimizationJob,
} from "./contracts";
import { createHostedRepository, type HostedRepository } from "./repository";
import { dashboardHtml } from "./dashboard";

export interface HostedApiDependencies {
  readonly repository: HostedRepository;
  readonly startExecution: (jobId: string) => Promise<string>;
  readonly approveTask: (token: string, approved: boolean) => Promise<void>;
  readonly now: () => Date;
  readonly createJobId: () => string;
  readonly apiSecret?: string;
  readonly deleteFunction?: (functionName: string) => Promise<void>;
  readonly deleteLogGroup?: (functionName: string) => Promise<void>;
  readonly listLambdas?: () => Promise<readonly {
    functionName: string;
    functionArn: string;
    runtime?: string;
    architecture?: string;
    memoryMb?: number;
    timeoutSeconds?: number;
    lastModified?: string;
  }[]>;
}

export function createHostedApiHandler(dependencies: HostedApiDependencies) {
  return async (event: HttpApiEvent): Promise<HttpResponse> => {
    try {
      const method = event.requestContext?.http?.method ?? "";
      const path = event.rawPath ?? "";
      if (method === "GET" && path === "/health") {
        return response(200, { status: "ok" });
      }
      if (method === "GET" && path === "/") {
        return {
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: dashboardHtml,
        };
      }
      if (dependencies.apiSecret !== undefined
        && event.headers?.["x-fusion-api-key"] !== dependencies.apiSecret) {
        return response(401, { error: "Unauthorized" });
      }
      if (method === "POST" && path === "/jobs") {
        const request = createJobSchema.parse(parseBody(event.body));
        const jobId = dependencies.createJobId();
        const now = dependencies.now().toISOString();
        const workflowKey = `jobs/${jobId}/workflow.json`;
        await dependencies.repository.putJson(workflowKey, request.workflow);
        await dependencies.repository.putJob({
          jobId,
          status: "SUBMITTED",
          createdAt: now,
          updatedAt: now,
          workflowKey,
          minimumImprovementPercent: request.minimumImprovementPercent,
        });
        const executionArn = await dependencies.startExecution(jobId);
        const job = await dependencies.repository.patchJob(jobId, {
          executionArn,
        });
        return response(202, publicJob(job));
      }
      if (method === "GET" && path === "/lambdas") {
        if (dependencies.listLambdas === undefined) {
          throw new Error("Lambda inventory is not configured");
        }
        return response(200, { functions: await dependencies.listLambdas() });
      }
      if (method === "GET" && path === "/jobs") {
        return response(200, {
          jobs: (await dependencies.repository.listJobs(100)).map(publicJob),
        });
      }
      const jobId = event.pathParameters?.jobId;
      if (method === "GET" && jobId !== undefined) {
        if (path.endsWith("/plan")) {
          const job = await dependencies.repository.getJob(jobId);
          if (job?.planKey === undefined) {
            return response(404, { error: "Plan not available" });
          }
          return response(200, await dependencies.repository.getJson(job.planKey));
        }
        if (path.endsWith("/report")) {
          const job = await dependencies.repository.getJob(jobId);
          if (job?.reportKey === undefined) {
            return response(404, { error: "Report not available" });
          }
          return response(200, await dependencies.repository.getJson(job.reportKey));
        }
        const job = await dependencies.repository.getJob(jobId);
        return job === undefined
          ? response(404, { error: "Job not found" })
          : response(200, publicJob(job));
      }
      if (method === "DELETE" && jobId !== undefined) {
        const job = await dependencies.repository.getJob(jobId);
        if (job === undefined) return response(404, { error: "Job not found" });
        if (job.deployedFunctionName !== undefined) {
          if (dependencies.deleteFunction === undefined) {
            throw new Error("Hosted Lambda cleanup is not configured");
          }
          await dependencies.deleteFunction(job.deployedFunctionName);
          await dependencies.deleteLogGroup?.(job.deployedFunctionName);
        }
        for (const key of [job.workflowKey, job.planKey, job.reportKey]) {
          if (key !== undefined) await dependencies.repository.deleteObject(key);
        }
        const updated = await dependencies.repository.updateJob(jobId, "CLEANED");
        return response(200, publicJob(updated));
      }
      if (method === "POST" && jobId !== undefined
        && (path.endsWith("/approve") || path.endsWith("/reject"))) {
        const job = await dependencies.repository.getJob(jobId);
        if (job === undefined) return response(404, { error: "Job not found" });
        if (job.status !== "WAITING_FOR_APPROVAL" || job.taskToken === undefined) {
          return response(409, { error: "Job is not waiting for approval" });
        }
        const approved = path.endsWith("/approve");
        const updated = await dependencies.repository.updateJob(
          jobId,
          approved ? "APPROVED" : "REJECTED",
        );
        await dependencies.approveTask(job.taskToken, approved);
        await dependencies.repository.patchJob(jobId, {
          taskToken: "CONSUMED",
        });
        return response(200, publicJob(updated));
      }
      return response(404, { error: "Route not found" });
    } catch (error) {
      return response(400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

function defaultDependencies(): HostedApiDependencies {
  const region = process.env.AWS_REGION;
  const bucketName = required("ARTIFACT_BUCKET");
  const tableName = required("JOBS_TABLE");
  const stateMachineArn = required("ORCHESTRATOR_ARN");
  const repository = createHostedRepository(
    region === undefined
      ? { bucketName, tableName }
      : { bucketName, tableName, region },
  );
  const sfn = new SFNClient(region === undefined ? {} : { region });
  const lambda = new LambdaClient(region === undefined ? {} : { region });
  const logs = new CloudWatchLogsClient(region === undefined ? {} : { region });
  return {
    repository,
    startExecution: async (jobId) => {
      const result = await sfn.send(new StartExecutionCommand({
        stateMachineArn,
        input: JSON.stringify({ jobId }),
        name: `job-${jobId}`,
      }));
      if (result.executionArn === undefined) throw new Error("No execution ARN returned");
      return result.executionArn;
    },
    approveTask: async (token, approved) => {
      await sfn.send(new SendTaskSuccessCommand({
        taskToken: token,
        output: JSON.stringify({ approved }),
      }));
    },
    now: () => new Date(),
    createJobId: () => randomUUID(),
    apiSecret: required("API_SECRET"),
    deleteFunction: async (functionName) => {
      if (!functionName.startsWith("lambda-fusion-job-")) {
        throw new Error("Refusing to delete a non-job Lambda");
      }
      await lambda.send(new DeleteFunctionCommand({ FunctionName: functionName }));
    },
    deleteLogGroup: async (functionName) => {
      try {
        await logs.send(new DeleteLogGroupCommand({
          logGroupName: `/aws/lambda/${functionName}`,
        }));
      } catch (error) {
        if (!(error instanceof LogGroupNotFoundException)) throw error;
      }
    },
    listLambdas: async () => {
      const functions: Array<{
        functionName: string;
        functionArn: string;
        runtime?: string;
        architecture?: string;
        memoryMb?: number;
        timeoutSeconds?: number;
        lastModified?: string;
      }> = [];
      let marker: string | undefined;
      do {
        const result = await lambda.send(new ListFunctionsCommand({
          ...(marker === undefined ? {} : { Marker: marker }),
          MaxItems: 50,
        }));
        for (const item of result.Functions ?? []) {
          if (item.FunctionName === undefined || item.FunctionArn === undefined) continue;
          if (item.FunctionName.startsWith("lambda-fusion-hosted-")) continue;
          functions.push({
            functionName: item.FunctionName,
            functionArn: item.FunctionArn,
            ...(item.Runtime === undefined ? {} : { runtime: item.Runtime }),
            ...(item.Architectures?.[0] === undefined
              ? {}
              : { architecture: item.Architectures[0] }),
            ...(item.MemorySize === undefined ? {} : { memoryMb: item.MemorySize }),
            ...(item.Timeout === undefined ? {} : { timeoutSeconds: item.Timeout }),
            ...(item.LastModified === undefined ? {} : { lastModified: item.LastModified }),
          });
        }
        marker = result.NextMarker;
      } while (marker !== undefined);
      return functions.sort((left, right) =>
        left.functionName.localeCompare(right.functionName),
      );
    },
  };
}

let cachedHandler: ReturnType<typeof createHostedApiHandler> | undefined;

export const handler = async (event: HttpApiEvent): Promise<HttpResponse> => {
  cachedHandler ??= createHostedApiHandler(defaultDependencies());
  return cachedHandler(event);
};

function parseBody(body: string | null | undefined): unknown {
  if (body === undefined || body === null || body === "") return {};
  return JSON.parse(body) as unknown;
}

function response(statusCode: number, value: unknown): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}

function publicJob(job: OptimizationJob): Omit<OptimizationJob, "taskToken"> {
  const { taskToken: _taskToken, ...publicFields } = job;
  return publicFields;
}
