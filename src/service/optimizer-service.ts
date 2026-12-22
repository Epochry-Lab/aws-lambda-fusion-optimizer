import { WorkflowGraph } from "../graph/workflow-graph";
import { findFusionGroups } from "../optimizer/fusion-engine";
import { workflowSchema, type Workflow } from "../parser/workflow-parser";

export interface HostedOptimizationPlan {
  readonly workflow: string;
  readonly minimumImprovementPercent: number;
  readonly fusionGroups: readonly {
    readonly proposedFunctionName: string;
    readonly steps: readonly string[];
    readonly functions: readonly string[];
    readonly originalResponseMs: number;
    readonly fusedResponseMs: number;
    readonly estimatedSavingsMs: number;
    readonly estimatedImprovementPercent: number;
  }[];
}

export function optimizeWorkflow(
  workflowInput: unknown,
  minimumImprovementPercent = 0,
): HostedOptimizationPlan {
  if (!Number.isFinite(minimumImprovementPercent)
    || minimumImprovementPercent < 0
    || minimumImprovementPercent > 100) {
    throw new Error("Minimum improvement must be between 0 and 100");
  }
  const workflow: Workflow = workflowSchema.parse(workflowInput);
  const groups = findFusionGroups(new WorkflowGraph(workflow)).filter(
    (group) => group.estimatedImprovementPercent >= minimumImprovementPercent,
  );
  return {
    workflow: workflow.name,
    minimumImprovementPercent,
    fusionGroups: groups.map((group) => ({
      proposedFunctionName: group.proposedFunctionName,
      steps: group.steps.map((step) => step.id),
      functions: group.steps.map((step) => step.function),
      originalResponseMs: group.originalResponseMs,
      fusedResponseMs: group.fusedResponseMs,
      estimatedSavingsMs: group.estimatedSavingsMs,
      estimatedImprovementPercent:
        Math.round(group.estimatedImprovementPercent * 100) / 100,
    })),
  };
}
