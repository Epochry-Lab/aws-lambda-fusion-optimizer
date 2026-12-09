import { WorkflowGraph } from "../src/graph/workflow-graph";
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
