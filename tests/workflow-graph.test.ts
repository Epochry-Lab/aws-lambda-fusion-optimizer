import {
  WorkflowGraph,
  WorkflowGraphError,
} from "../src/graph/workflow-graph";
import { parseWorkflowYaml } from "../src/parser/workflow-parser";

describe("WorkflowGraph", () => {
  const workflow = parseWorkflowYaml(`
    name: checkout
    steps:
      - id: validate
        function: validate-order
      - id: charge
        function: charge-payment
        dependsOn: [validate]
      - id: receipt
        function: send-receipt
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
      steps:
        - id: repeated
          function: first-function
        - id: repeated
          function: second-function
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Duplicate step ID: "repeated"');
  });

  it("rejects dependencies that do not exist", () => {
    const workflow = parseWorkflowYaml(`
      name: missing
      steps:
        - id: charge
          function: charge-payment
          dependsOn: [validate]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Step "charge" depends on missing step "validate"');
  });

  it("rejects a step that depends on itself", () => {
    const workflow = parseWorkflowYaml(`
      name: self-dependency
      steps:
        - id: validate
          function: validate-order
          dependsOn: [validate]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow('Step "validate" cannot depend on itself');
  });

  it("rejects dependency cycles and shows the cycle path", () => {
    const workflow = parseWorkflowYaml(`
      name: cycle
      steps:
        - id: prepare
          function: prepare-order
          dependsOn: [deliver]
        - id: charge
          function: charge-payment
          dependsOn: [prepare]
        - id: deliver
          function: deliver-order
          dependsOn: [charge]
    `);

    expect(() => new WorkflowGraph(workflow))
      .toThrow("Dependency cycle detected: prepare -> deliver -> charge -> prepare");
    expect(() => new WorkflowGraph(workflow)).toThrow(WorkflowGraphError);
  });
});
