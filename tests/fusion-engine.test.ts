import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowYaml } from "../src/parser/workflow-parser";

function findGroupIds(source: string): string[][] {
  const graph = new WorkflowGraph(parseWorkflowYaml(source));
  return findFusionGroups(graph).map((group) =>
    group.steps.map((step) => step.id),
  );
}

describe("findFusionGroups", () => {
  it("finds a maximal sequential function chain", () => {
    expect(findGroupIds(`
      name: sequential
      steps:
        - id: validate
          function: validate-order
        - id: charge
          function: charge-payment
          dependsOn: [validate]
        - id: receipt
          function: send-receipt
          dependsOn: [charge]
    `)).toEqual([["validate", "charge", "receipt"]]);
  });

  it("stops before a fan-out to preserve parallelism", () => {
    expect(findGroupIds(`
      name: fanout
      steps:
        - id: prepare
          function: prepare-order
        - id: charge
          function: charge-payment
          dependsOn: [prepare]
        - id: notify
          function: send-notification
          dependsOn: [prepare]
    `)).toEqual([]);
  });

  it("starts a new group after independent fan-out branches rejoin", () => {
    expect(findGroupIds(`
      name: fanout-and-join
      steps:
        - id: prepare
          function: prepare-order
        - id: charge
          function: charge-payment
          dependsOn: [prepare]
        - id: notify
          function: send-notification
          dependsOn: [prepare]
        - id: collect
          function: collect-results
          dependsOn: [charge, notify]
        - id: archive
          function: archive-order
          dependsOn: [collect]
    `)).toEqual([["collect", "archive"]]);
  });

  it("does not fuse across conditioned steps", () => {
    expect(findGroupIds(`
      name: conditional
      steps:
        - id: validate
          function: validate-order
        - id: charge
          function: charge-payment
          dependsOn: [validate]
          condition: order.approved
        - id: receipt
          function: send-receipt
          dependsOn: [charge]
    `)).toEqual([]);
  });
});
