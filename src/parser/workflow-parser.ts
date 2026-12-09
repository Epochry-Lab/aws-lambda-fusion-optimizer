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
  steps: z.array(workflowStepSchema).min(1, "Workflow must contain at least one step"),
});

export type WorkflowStep = z.infer<typeof workflowStepSchema>;
export type Workflow = z.infer<typeof workflowSchema>;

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
