import type { Workflow, WorkflowStep } from "../parser/workflow-parser";

export class WorkflowGraph {
  readonly workflow: Workflow;

  private readonly stepsById = new Map<string, WorkflowStep>();
  private readonly dependencyIds = new Map<string, string[]>();
  private readonly dependentIds = new Map<string, string[]>();

  constructor(workflow: Workflow) {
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
