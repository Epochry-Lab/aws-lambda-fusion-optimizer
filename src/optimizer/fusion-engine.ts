import type { WorkflowGraph } from "../graph/workflow-graph";
import type { WorkflowStep } from "../parser/workflow-parser";

export interface FusionGroup {
  readonly steps: readonly WorkflowStep[];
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
    groups.push({ steps: chain });
  }

  return groups;
}
