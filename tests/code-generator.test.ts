import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CodeGenerationError,
  generateFusionHandlers,
} from "../src/generator/code-generator";
import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowFile, parseWorkflowYaml } from "../src/parser/workflow-parser";

describe("generateFusionHandlers", () => {
  let outputDirectory: string;

  beforeEach(async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), "fusion-generator-"));
  });

  afterEach(async () => {
    await rm(outputDirectory, { recursive: true, force: true });
  });

  it("generates and runs a sequential mediator handler", async () => {
    const workflow = await parseWorkflowFile(
      join(__dirname, "..", "examples", "sequential.yaml"),
    );
    const groups = findFusionGroups(new WorkflowGraph(workflow));
    const sourceRoot = join(__dirname, "..", "examples");

    const [artifact] = await generateFusionHandlers(
      groups,
      sourceRoot,
      outputDirectory,
    );
    expect(artifact).toBeDefined();

    const generatedSource = await readFile(artifact!.handlerFile, "utf8");
    expect(generatedSource).toContain("currentEvent = await handler2");

    const generatedModule = require(artifact!.handlerFile) as {
      handler: (
        event: Record<string, unknown>,
        context: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
    };
    await expect(generatedModule.handler(
      { orderId: "order-1" },
      { requestId: "request-1" },
    )).resolves.toEqual({
      orderId: "order-1",
      requestId: "request-1",
      charged: true,
      receiptSent: true,
      trace: ["validate", "charge", "receipt"],
    });
  });

  it("rejects a selected step without source metadata", async () => {
    const workflow = parseWorkflowYaml(`
      name: missing-source
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: first
          function: first-function
          executionMs: 10
        - id: second
          function: second-function
          executionMs: 10
          dependsOn: [first]
    `);

    await expect(generateFusionHandlers(
      findFusionGroups(new WorkflowGraph(workflow)),
      outputDirectory,
      outputDirectory,
    )).rejects.toThrow('Step "first" is missing source handler metadata');
  });

  it("rejects source modules outside the source root", async () => {
    const workflow = parseWorkflowYaml(`
      name: escaping-source
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: first
          function: first-function
          executionMs: 10
          source: { module: ../outside.js, export: handler }
        - id: second
          function: second-function
          executionMs: 10
          source: { module: ../outside.js, export: handler }
          dependsOn: [first]
    `);

    await expect(generateFusionHandlers(
      findFusionGroups(new WorkflowGraph(workflow)),
      outputDirectory,
      outputDirectory,
    )).rejects.toThrow(CodeGenerationError);
  });
});
