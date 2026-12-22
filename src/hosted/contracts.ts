import { z } from "zod";

export const createJobSchema = z.object({
  workflow: z.unknown(),
  minimumImprovementPercent: z.number().min(0).max(100).default(0),
});

export type JobStatus =
  | "SUBMITTED"
  | "ANALYZING"
  | "WAITING_FOR_APPROVAL"
  | "APPROVED"
  | "DEPLOYING"
  | "DEPLOYED"
  | "REJECTED"
  | "COMPLETED"
  | "FAILED"
  | "CLEANED";

export interface OptimizationJob {
  readonly jobId: string;
  readonly status: JobStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly workflowKey: string;
  readonly minimumImprovementPercent: number;
  readonly executionArn?: string;
  readonly taskToken?: string;
  readonly planKey?: string;
  readonly reportKey?: string;
  readonly error?: string;
  readonly deployedFunctionName?: string;
  readonly deployedFunctionArn?: string;
  readonly deployedFunctionVersion?: string;
  readonly deployedArtifactSha256?: string;
}

export interface HttpApiEvent {
  readonly requestContext?: { readonly http?: { readonly method?: string } };
  readonly rawPath?: string;
  readonly pathParameters?: Record<string, string | undefined>;
  readonly headers?: Record<string, string | undefined>;
  readonly body?: string | null;
}

export interface HttpResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
