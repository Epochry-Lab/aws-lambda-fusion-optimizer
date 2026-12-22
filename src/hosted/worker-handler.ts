import type { OptimizationJob } from "./contracts";
import { createHostedRepository, type HostedRepository } from "./repository";
import { optimizeWorkflow } from "../service/optimizer-service";

export interface WorkerEvent {
  readonly action:
    | "ANALYZE"
    | "WAIT_FOR_APPROVAL"
    | "COMPLETE"
    | "REJECT"
    | "FAIL"
    | "CLEANUP";
  readonly jobId: string;
  readonly taskToken?: string;
  readonly error?: string;
}

export function createHostedWorkerHandler(repository: HostedRepository) {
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
  cachedHandler ??= createHostedWorkerHandler(createHostedRepository(
    region === undefined
      ? { bucketName, tableName }
      : { bucketName, tableName, region },
  ));
  return cachedHandler(event);
};

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}
