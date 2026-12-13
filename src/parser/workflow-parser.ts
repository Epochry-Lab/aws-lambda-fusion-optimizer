import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parse } from "yaml";

const sourceHandlerSchema = z.object({
  module: z.string().trim().min(1, "Source module path cannot be empty"),
  export: z.string()
    .trim()
    .regex(
      /^[A-Za-z_$][A-Za-z0-9_$]*$/,
      "Source export must be a valid JavaScript identifier",
    ),
});

export const deploymentSchema = z.object({
  region: z.string()
    .trim()
    .regex(/^[a-z]{2}(?:-gov)?-[a-z]+-\d+$/, "Invalid AWS region"),
  roleArn: z.string()
    .trim()
    .regex(
      /^arn:(?:aws|aws-us-gov|aws-cn):iam::\d{12}:role\/.+$/,
      "Invalid Lambda execution role ARN",
    ),
  runtime: z.enum(["nodejs20.x", "nodejs22.x"]).default("nodejs22.x"),
  architecture: z.enum(["arm64", "x86_64"]).default("arm64"),
  timeoutSeconds: z.number().int().min(1).max(900).default(30),
  memoryMb: z.number().int().min(128).max(10240).default(128),
});

export const workflowStepSchema = z.object({
  id: z.string().trim().min(1, "Step id cannot be empty"),
  function: z.string().trim().min(1, "Function name cannot be empty"),
  executionMs: z.number().finite().nonnegative(),
  source: sourceHandlerSchema.optional(),
  dependsOn: z.array(z.string().trim().min(1)).default([]),
  condition: z.string().trim().min(1).optional(),
});

export const workflowSchema = z.object({
  name: z.string().trim().min(1, "Workflow name cannot be empty"),
  defaults: z.object({
    coldStartMs: z.number().finite().nonnegative(),
    invocationMs: z.number().finite().nonnegative(),
  }),
  handoff: z.literal("output-to-event").default("output-to-event"),
  deployment: deploymentSchema.optional(),
  steps: z.array(workflowStepSchema).min(1, "Workflow must contain at least one step"),
});

export type WorkflowStep = z.infer<typeof workflowStepSchema>;
export type Workflow = z.infer<typeof workflowSchema>;
export type DeploymentSettings = z.infer<typeof deploymentSchema>;

export class WorkflowValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkflowValidationError";
  }
}

export function parseWorkflowYaml(source: string): Workflow {
  let value: unknown;

  try {
    value = parse(source);
  } catch (error) {
    throw new WorkflowValidationError(
      `Workflow contains invalid YAML: ${getErrorMessage(error)}`,
      { cause: error },
    );
  }

  const result = workflowSchema.safeParse(value);

  if (!result.success) {
    throw new WorkflowValidationError(
      `Workflow has invalid fields:\n${z.prettifyError(result.error)}`,
      { cause: result.error },
    );
  }

  return result.data;
}

export async function parseWorkflowFile(filePath: string): Promise<Workflow> {
  const source = await readFile(filePath, "utf8");
  return parseWorkflowYaml(source);
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
