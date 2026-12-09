import type { WorkflowGraph } from "../graph/workflow-graph";
import type { WorkflowStep } from "../parser/workflow-parser";

export interface FusionGroup {
  readonly proposedFunctionName: string;
  readonly steps: readonly WorkflowStep[];
  readonly selectionReason: string;
  readonly originalResponseMs: number;
  readonly fusedResponseMs: number;
  readonly estimatedSavingsMs: number;
  readonly estimatedImprovementPercent: number;
}

export function findFusionGroups(graph: WorkflowGraph): FusionGroup[] {
  const groups: FusionGroup[] = [];
  const assigned = new Set<string>();

  for (const step of graph.steps) {
    if (assigned.has(step.id) || step.condition !== undefined) {
      continue;
    }

    const chain = [step];
    let current = step;

    while (true) {
      const dependents = graph.getDependents(current.id);
      if (dependents.length !== 1) {
        break;
      }

      const next = dependents[0];
      if (
        next === undefined
        || next.condition !== undefined
        || assigned.has(next.id)
        || graph.getDependencies(next.id).length !== 1
      ) {
        break;
      }

      chain.push(next);
      current = next;
    }

    if (chain.length < 2) {
      continue;
    }

    for (const chainStep of chain) {
      assigned.add(chainStep.id);
    }
    groups.push(createFusionGroup(
      graph.workflow.name,
      chain,
      graph.workflow.defaults.coldStartMs,
      graph.workflow.defaults.invocationMs,
    ));
  }

  return groups;
}

function createFusionGroup(
  workflowName: string,
  steps: readonly WorkflowStep[],
  coldStartMs: number,
  invocationMs: number,
): FusionGroup {
  const executionMs = steps.reduce(
    (total, step) => total + step.executionMs,
    0,
  );
  const perInvocationOverheadMs = coldStartMs + invocationMs;
  const originalResponseMs = executionMs
    + (steps.length * perInvocationOverheadMs);
  const fusedResponseMs = executionMs + perInvocationOverheadMs;
  const estimatedSavingsMs = originalResponseMs - fusedResponseMs;
  const estimatedImprovementPercent = originalResponseMs === 0
    ? 0
    : (estimatedSavingsMs / originalResponseMs) * 100;

  const firstStep = steps[0];
  const lastStep = steps[steps.length - 1];
  if (firstStep === undefined || lastStep === undefined) {
    throw new Error("Fusion group must contain at least one step");
  }

  return {
    proposedFunctionName: createFunctionName(
      workflowName,
      firstStep.id,
      lastStep.id,
    ),
    steps,
    selectionReason:
      "Selected because the steps form an unconditional one-to-one chain.",
    originalResponseMs,
    fusedResponseMs,
    estimatedSavingsMs,
    estimatedImprovementPercent,
  };
}

function createFunctionName(
  workflowName: string,
  firstStepId: string,
  lastStepId: string,
): string {
  const rawName = `${workflowName}-${firstStepId}-${lastStepId}-fused`;
  const sanitizedName = rawName
    .replace(/[^A-Za-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return sanitizedName.slice(0, 64);
}
