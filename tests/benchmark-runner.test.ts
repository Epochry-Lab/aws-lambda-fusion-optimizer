import { join } from "node:path";

import {
  benchmarkObservedInvocations,
  benchmarkControlledComparison,
  BenchmarkError,
  compareFusionGroupOutput,
  OutputComparisonError,
  parseLambdaReport,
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

describe("observed Lambda benchmark", () => {
  const warmReport =
    "REPORT RequestId: warm\tDuration: 12.00 ms\tBilled Duration: 13 ms\tMemory Size: 128 MB\tMax Memory Used: 70 MB\t\n";
  const coldReport =
    "REPORT RequestId: cold\tDuration: 20.00 ms\tBilled Duration: 170 ms\tMemory Size: 128 MB\tMax Memory Used: 71 MB\tInit Duration: 149.50 ms\t\n";

  it("parses warm and init-bearing REPORT lines", () => {
    expect(parseLambdaReport(warmReport)).toEqual({
      durationMs: 12,
      billedDurationMs: 13,
      memorySizeMb: 128,
      maxMemoryUsedMb: 70,
    });

    expect(parseLambdaReport(coldReport)).toMatchObject({
      durationMs: 20,
      initDurationMs: 149.5,
    });
  });

  describe("controlled original versus fused benchmark", () => {
    const report =
      "REPORT RequestId: test\tDuration: 10.00 ms\tBilled Duration: 11 ms\tMemory Size: 128 MB\tMax Memory Used: 70 MB\t\n";

    it("aggregates original chain and fused samples with equivalent outputs", async () => {
      const originalNames = ["validate", "charge", "receipt"];
      await expect(benchmarkControlledComparison(
        2,
        { trace: [] },
        originalNames,
        async (functionName, event) => ({
          payload: {
            trace: [
              ...((event as { trace: string[] }).trace),
              functionName,
            ],
          },
          logs: report,
        }),
        async () => ({
          payload: { trace: originalNames },
          logs: report,
        }),
      )).resolves.toMatchObject({
        sampleCount: 2,
        original: {
          lambdaDurationMs: { min: 30, median: 30, max: 30, average: 30 },
          billedDurationMs: { min: 33, median: 33, max: 33, average: 33 },
        },
        fused: {
          lambdaDurationMs: { min: 10, median: 10, max: 10, average: 10 },
        },
        outputsEquivalent: true,
        classification: "client-sequential-observed-comparison",
      });
    });

    it("fails when one sample produces different output", async () => {
      await expect(benchmarkControlledComparison(
        1,
        {},
        ["first"],
        async () => ({ payload: { ok: true }, logs: report }),
        async () => ({ payload: { ok: false }, logs: report }),
      )).rejects.toThrow("Benchmark output mismatch at $.ok");
    });
  });

  it("summarizes observed samples without claiming controlled cold/warm", async () => {
    const reports = [coldReport, warmReport, warmReport, warmReport, warmReport];
    let index = 0;
    await expect(benchmarkObservedInvocations(
      5,
      265,
      async () => ({ logs: reports[index++]! }),
    )).resolves.toEqual({
      sampleCount: 5,
      samplesWithInitDuration: 1,
      durationMs: { min: 12, median: 12, max: 20, average: 13.6 },
      billedDurationMs: { min: 13, median: 13, max: 170, average: 44.4 },
      initDurationMs: { min: 149.5, median: 149.5, max: 149.5, average: 149.5 },
      estimatedFusedResponseMs: 265,
      medianMinusEstimateMs: -253,
      classification: "observed-not-controlled-cold-warm",
    });
  });

  it("rejects missing REPORT logs and invalid sample counts", async () => {
    expect(() => parseLambdaReport("START\nEND\n"))
      .toThrow("did not contain a REPORT line");
    await expect(benchmarkObservedInvocations(
      0,
      265,
      async () => ({ logs: warmReport }),
    )).rejects.toBeInstanceOf(BenchmarkError);
  });
});
