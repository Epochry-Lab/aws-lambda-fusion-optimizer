import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";

import {
  CodeGenerationError,
  generateFusionHandlers,
  generateOriginalHandlers,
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
    const examplesDirectory = join(__dirname, "..", "examples");
    const temporarySourceRoot = join(outputDirectory, "original-source");
    for (const stepName of ["validate", "charge", "receipt"]) {
      const destination = join(
        temporarySourceRoot,
        "functions",
        stepName,
        "index.js",
      );
      await mkdir(join(destination, ".."), { recursive: true });
      await copyFile(
        join(examplesDirectory, "functions", stepName, "index.js"),
        destination,
      );
    }
    await copyFile(
      join(
        examplesDirectory,
        "functions",
        "validate",
        "trace-helper.js",
      ),
      join(
        temporarySourceRoot,
        "functions",
        "validate",
        "trace-helper.js",
      ),
    );
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const groups = findFusionGroups(new WorkflowGraph(workflow));

    const [artifact] = await generateFusionHandlers(
      groups,
      temporarySourceRoot,
      outputDirectory,
    );
    expect(artifact).toBeDefined();

    await rm(temporarySourceRoot, { recursive: true, force: true });

    const generatedSource = await readFile(artifact!.handlerFile, "utf8");
    expect(generatedSource).toContain("currentEvent = await handler2");
    expect(generatedSource).toContain('require("./source/functions/validate/index.js")');

    const bundledValidateSource = await readFile(join(
      artifact!.handlerFile,
      "..",
      "source",
      "functions",
      "validate",
      "index.js",
    ), "utf8");
    expect(bundledValidateSource).toContain("appendValidationTrace");
    expect(bundledValidateSource).not.toContain('require("yaml")');
    expect(bundledValidateSource).not.toContain('require("./trace-helper")');

    const manifest = JSON.parse(
      await readFile(artifact!.manifestFile, "utf8"),
    ) as { handler: string; sources: Array<{ module: string }> };
    expect(manifest.handler).toBe("index.handler");
    expect(manifest.sources[0]?.module)
      .toBe("source/functions/validate/index.js");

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

  it("creates a deterministic runnable Lambda ZIP", async () => {
    const examplesDirectory = join(__dirname, "..", "examples");
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const groups = findFusionGroups(new WorkflowGraph(workflow));

    const [firstArtifact] = await generateFusionHandlers(
      groups,
      examplesDirectory,
      outputDirectory,
      { zip: true },
    );
    expect(firstArtifact?.zipFile).toBeDefined();
    const firstZip = await readFile(firstArtifact!.zipFile!);

    const [secondArtifact] = await generateFusionHandlers(
      groups,
      examplesDirectory,
      outputDirectory,
      { zip: true },
    );
    const secondZip = await readFile(secondArtifact!.zipFile!);
    expect(secondZip).toEqual(firstZip);

    const extracted = unzipSync(new Uint8Array(firstZip));
    expect(Object.keys(extracted).sort()).toEqual([
      "fusion-manifest.json",
      "index.js",
      "source/functions/charge/index.js",
      "source/functions/receipt/index.js",
      "source/functions/validate/index.js",
    ]);

    const extractedDirectory = join(outputDirectory, "extracted");
    for (const [path, contents] of Object.entries(extracted)) {
      const destination = join(extractedDirectory, ...path.split("/"));
      await mkdir(join(destination, ".."), { recursive: true });
      await writeFile(destination, contents);
    }
    const extractedModule = require(
      join(extractedDirectory, "index.js"),
    ) as { handler: (event: object, context: object) => Promise<object> };
    await expect(extractedModule.handler({}, { requestId: "zip-request" }))
      .resolves.toMatchObject({
        requestId: "zip-request",
        trace: ["validate", "charge", "receipt"],
      });
  });

  it("packages each original handler as an independent Lambda", async () => {
    const examplesDirectory = join(__dirname, "..", "examples");
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const artifacts = await generateOriginalHandlers(
      workflow,
      examplesDirectory,
      outputDirectory,
      { zip: true },
    );

    expect(artifacts.map((artifact) => artifact.functionName)).toEqual([
      "sequential-validate-original",
      "sequential-charge-original",
      "sequential-receipt-original",
    ]);
    let event: Record<string, unknown> = { orderId: "original-order" };
    for (const artifact of artifacts) {
      expect(artifact.zipFile).toBeDefined();
      const sourceModule = require(artifact.handlerFile) as {
        handler: (
          event: Record<string, unknown>,
          context: object,
        ) => Promise<Record<string, unknown>> | Record<string, unknown>;
      };
      const result = sourceModule.handler(event, { requestId: "original" });
      expect(result).toBeInstanceOf(Promise);
      event = await result;
    }
    expect(event).toMatchObject({
      orderId: "original-order",
      charged: true,
      receiptSent: true,
      trace: ["validate", "charge", "receipt"],
    });
  });

  it("adds a sanitized suffix to original comparison names", async () => {
    const examplesDirectory = join(__dirname, "..", "examples");
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const artifacts = await generateOriginalHandlers(
      workflow,
      examplesDirectory,
      outputDirectory,
      { nameSuffix: "async fix" },
    );
    expect(artifacts[0]?.functionName)
      .toBe("sequential-validate-original-async-fix");
  });
});
