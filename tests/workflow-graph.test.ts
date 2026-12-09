import {
  WorkflowGraph,
  WorkflowGraphError,
} from "../src/graph/workflow-graph";
import { parseWorkflowYaml } from "../src/parser/workflow-parser";

describe("WorkflowGraph", () => {
  const workflow = parseWorkflowYaml(`
    name: checkout
    defaults: { coldStartMs: 100, invocationMs: 15 }
    steps:
      - id: validate
        function: validate-order
        executionMs: 40
      - id: charge
        function: charge-payment
        executionMs: 80
        dependsOn: [validate]
      - id: receipt
        function: send-receipt
        executionMs: 30
        dependsOn: [charge]
  `);

  const graph = new WorkflowGraph(workflow);

  it("finds a step by its ID", () => {
    expect(graph.getStep("charge")?.function).toBe("charge-payment");
    expect(graph.getStep("missing")).toBeUndefined();
  });

  it("finds the steps that must run before a step", () => {
    expect(graph.getDependencies("charge").map((step) => step.id))
      .toEqual(["validate"]);
  });

  it("finds the steps that run after a step", () => {
    expect(graph.getDependents("charge").map((step) => step.id))
      .toEqual(["receipt"]);
  });

  it("returns empty connections for a missing step", () => {
    expect(graph.getDependencies("missing")).toEqual([]);
    expect(graph.getDependents("missing")).toEqual([]);
  });
});

describe("WorkflowGraph validation", () => {
  it("rejects duplicate step IDs", () => {
    const workflow = parseWorkflowYaml(`
      name: duplicate
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: repeated
          function: first-function
          executionMs: 10
        - id: repeated
          function: second-function
          executionMs: 20
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Duplicate step ID: "repeated"');
  });

  it("rejects dependencies that do not exist", () => {
    const workflow = parseWorkflowYaml(`
      name: missing
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [validate]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Step "charge" depends on missing step "validate"');
  });

  it("rejects a step that depends on itself", () => {
    const workflow = parseWorkflowYaml(`
      name: self-dependency
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
          dependsOn: [validate]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Step "validate" cannot depend on itself');
  });

  it("rejects dependency cycles and shows the cycle path", () => {
    const workflow = parseWorkflowYaml(`
      name: cycle
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: prepare
          function: prepare-order
          executionMs: 40
          dependsOn: [deliver]
        - id: charge
          function: charge-payment
          executionMs: 80
          dependsOn: [prepare]
        - id: deliver
          function: deliver-order
          executionMs: 30
          dependsOn: [charge]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow("Dependency cycle detected: prepare -> deliver -> charge -> prepare");
    expect(() => new WorkflowGraph(workflow)).toThrow(WorkflowGraphError);
  });
});
