import { join } from "node:path";

import {
  compareFusionGroupOutput,
  OutputComparisonError,
} from "../src/benchmark/benchmark-runner";
import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowFile } from "../src/parser/workflow-parser";

describe("compareFusionGroupOutput", () => {
  async function getGroup() {
    const workflow = await parseWorkflowFile(join(
      __dirname,
      "..",
      "examples",
      "sequential.yaml",
    ));
    return findFusionGroups(new WorkflowGraph(workflow))[0]!;
  }

  it("accepts exactly equivalent JSON output", async () => {
    const group = await getGroup();
    await expect(compareFusionGroupOutput(
      group,
      join(__dirname, "..", "examples"),
      { orderId: "order-1" },
      async () => ({
        orderId: "order-1",
        trace: ["validate", "charge", "receipt"],
        charged: true,
        receiptSent: true,
      }),
    )).resolves.toMatchObject({
      equivalent: true,
      functionName: "sequential-validate-receipt-fused",
    });
  });

  it("reports the first differing JSON path", async () => {
    const group = await getGroup();
    await expect(compareFusionGroupOutput(
      group,
      join(__dirname, "..", "examples"),
      { orderId: "order-1" },
      async () => ({
        orderId: "order-1",
        trace: ["validate", "charge", "receipt"],
        charged: false,
        receiptSent: true,
      }),
    )).rejects.toThrow("Output mismatch at $.charged");
    await expect(compareFusionGroupOutput(
      group,
      join(__dirname, "..", "examples"),
      { orderId: "order-1" },
      async () => ({ charged: false }),
    )).rejects.toBeInstanceOf(OutputComparisonError);
  });
});
