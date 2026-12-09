import type { Workflow, WorkflowStep } from "../parser/workflow-parser";

export class WorkflowGraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowGraphError";
  }
}

export class WorkflowGraph {
  readonly workflow: Workflow;

  private readonly stepsById = new Map<string, WorkflowStep>();
  private readonly dependencyIds = new Map<string, string[]>();
  private readonly dependentIds = new Map<string, string[]>();

  constructor(workflow: Workflow) {
    validateWorkflowGraph(workflow);
    this.workflow = workflow;

    for (const step of workflow.steps) {
      this.stepsById.set(step.id, step);
      this.dependencyIds.set(step.id, [...step.dependsOn]);
      this.dependentIds.set(step.id, []);
    }

    for (const step of workflow.steps) {
      for (const dependencyId of step.dependsOn) {
        this.dependentIds.get(dependencyId)?.push(step.id);
      }
    }
  }

  get steps(): readonly WorkflowStep[] {
    return this.workflow.steps;
  }

  getStep(stepId: string): WorkflowStep | undefined {
    return this.stepsById.get(stepId);
  }

  getDependencies(stepId: string): readonly WorkflowStep[] {
    return this.getConnectedSteps(this.dependencyIds, stepId);
  }

  getDependents(stepId: string): readonly WorkflowStep[] {
    return this.getConnectedSteps(this.dependentIds, stepId);
  }

  private getConnectedSteps(
    connections: ReadonlyMap<string, string[]>,
    stepId: string,
  ): WorkflowStep[] {
    return (connections.get(stepId) ?? [])
      .map((connectedId) => this.stepsById.get(connectedId))
      .filter((step): step is WorkflowStep => step !== undefined);
  }
}

function validateWorkflowGraph(workflow: Workflow): void {
  const stepIds = new Set<string>();

  for (const step of workflow.steps) {
    if (stepIds.has(step.id)) {
      throw new WorkflowGraphError(`Duplicate step ID: "${step.id}"`);
    }

    stepIds.add(step.id);
  }

  for (const step of workflow.steps) {
    for (const dependencyId of step.dependsOn) {
      if (dependencyId === step.id) {
        throw new WorkflowGraphError(
          `Step "${step.id}" cannot depend on itself`,
        );
      }

      if (!stepIds.has(dependencyId)) {
        throw new WorkflowGraphError(
          `Step "${step.id}" depends on missing step "${dependencyId}"`,
        );
      }
    }
  }

  const stepsById = new Map(workflow.steps.map((step) => [step.id, step]));
  const visited = new Set<string>();
  const active = new Set<string>();
  const path: string[] = [];

  const visit = (stepId: string): void => {
    if (active.has(stepId)) {
      const cycleStart = path.indexOf(stepId);
      const cycle = [...path.slice(cycleStart), stepId];
      throw new WorkflowGraphError(
        `Dependency cycle detected: ${cycle.join(" -> ")}`,
      );
    }

    if (visited.has(stepId)) {
      return;
    }

    active.add(stepId);
    path.push(stepId);

    const step = stepsById.get(stepId);
    for (const dependencyId of step?.dependsOn ?? []) {
      visit(dependencyId);
    }

    path.pop();
    active.delete(stepId);
    visited.add(stepId);
  };

  for (const step of workflow.steps) {
    visit(step.id);
  }
}
