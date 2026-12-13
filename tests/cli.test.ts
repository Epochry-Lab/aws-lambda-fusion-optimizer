import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../src/cli";

describe("optimize command", () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it("prints fusion groups as JSON", async () => {
    const output: string[] = [];
    const errors: string[] = [];
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");

    await runCli(["node", "lambda-fusion", "optimize", workflowFile], {
      writeOutput: (message) => output.push(message),
      writeError: (message) => errors.push(message),
    });

    expect(errors).toEqual([]);
    expect(JSON.parse(output[0] ?? "")).toEqual({
      workflow: "sequential",
      minimumImprovementPercent: 0,
      fusionGroups: [{
        proposedFunctionName: "sequential-validate-receipt-fused",
        steps: ["validate", "charge", "receipt"],
        functions: ["validate-order", "charge-payment", "send-receipt"],
        sources: [
          { module: "functions/validate/index.js", export: "handler" },
          { module: "functions/charge/index.js", export: "handler" },
          { module: "functions/receipt/index.js", export: "handler" },
        ],
        selectionReason:
          "Selected because the steps form an unconditional one-to-one chain.",
        originalResponseMs: 495,
        fusedResponseMs: 265,
        estimatedSavingsMs: 230,
        estimatedImprovementPercent: 46.46,
      }],
    });
  });

  it("filters candidates below the requested improvement", async () => {
    const output: string[] = [];
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");

    await runCli([
      "node",
      "lambda-fusion",
      "optimize",
      workflowFile,
      "--min-improvement",
      "50",
    ], {
      writeOutput: (message) => output.push(message),
      writeError: () => undefined,
    });

    expect(JSON.parse(output[0] ?? "").fusionGroups).toEqual([]);
  });

  it("rejects an invalid improvement threshold", async () => {
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");

    await expect(runCli([
      "node",
      "lambda-fusion",
      "optimize",
      workflowFile,
      "--min-improvement",
      "101",
    ], {
      writeOutput: () => undefined,
      writeError: () => undefined,
    })).rejects.toThrow("Minimum improvement must be between 0 and 100");
  });

  it("reports workflow errors and sets a failing exit code", async () => {
    const errors: string[] = [];
    const missingFile = join(__dirname, "fixtures", "missing.yaml");

    await runCli(["node", "lambda-fusion", "optimize", missingFile], {
      writeOutput: () => undefined,
      writeError: (message) => errors.push(message),
    });

    expect(errors[0]).toContain("ENOENT");
    expect(process.exitCode).toBe(1);
  });

  it("generates runnable local handlers", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "fusion-cli-"));
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const sourceRoot = join(__dirname, "..", "examples");

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "generate",
        workflowFile,
        "--source-root",
        sourceRoot,
        "--output-dir",
        outputDirectory,
        "--zip",
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
      });

      const result = JSON.parse(output[0] ?? "") as {
        generatedHandlers: Array<{ handlerFile: string; zipFile: string }>;
      };
      expect(result.generatedHandlers).toHaveLength(1);
      expect(result.generatedHandlers[0]?.zipFile).toMatch(/\.zip$/);
      const generatedModule = require(
        result.generatedHandlers[0]!.handlerFile,
      ) as { handler: (event: object, context: object) => Promise<object> };
      await expect(generatedModule.handler({}, { requestId: "cli-request" }))
        .resolves.toMatchObject({
          requestId: "cli-request",
          trace: ["validate", "charge", "receipt"],
        });
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  it("prints a deployment plan without contacting AWS", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "fusion-plan-"));
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const sourceRoot = join(__dirname, "..", "examples");

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "plan-deployment",
        workflowFile,
        "--source-root",
        sourceRoot,
        "--output-dir",
        outputDirectory,
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
      });

      const result = JSON.parse(output[0] ?? "") as {
        contactsAws: boolean;
        deploymentPlans: Array<{ action: string; zipSha256: string }>;
      };
      expect(result.contactsAws).toBe(false);
      expect(result.deploymentPlans[0]?.action).toBe("create");
      expect(result.deploymentPlans[0]?.zipSha256)
        .toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  it("saves three preflighted original deployment plans", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "original-plan-"));
    const reportFile = join(outputDirectory, "original.deployment-plan.json");
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const sourceRoot = join(__dirname, "..", "examples");

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "plan-original-deployment",
        workflowFile,
        "--source-root",
        sourceRoot,
        "--output-dir",
        outputDirectory,
        "--report",
        reportFile,
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
        preflightDeployment: async (plans) => ({
          contactsAws: true,
          readOnly: true,
          callerIdentity: {
            account: "123456789012",
            arn: "arn:aws:iam::123456789012:user/tester",
            userId: "AIDATEST",
          },
          roleArn: plans[0]!.roleArn,
          availableFunctionNames: plans.map((plan) => plan.functionName),
        }),
      });

      const report = JSON.parse(await readFile(reportFile, "utf8")) as {
        deploymentPlans: Array<{ action: string; functionName: string }>;
      };
      expect(report.deploymentPlans).toHaveLength(3);
      expect(report.deploymentPlans.every((plan) => plan.action === "create"))
        .toBe(true);
      expect(JSON.parse(output[0] ?? "").deploymentPlans).toHaveLength(3);
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  it("prints an injected read-only AWS preflight result", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "fusion-preflight-"));
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const sourceRoot = join(__dirname, "..", "examples");

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "preflight-deployment",
        workflowFile,
        "--source-root",
        sourceRoot,
        "--output-dir",
        outputDirectory,
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
        preflightDeployment: async (plans) => ({
          contactsAws: true,
          readOnly: true,
          callerIdentity: {
            account: "123456789012",
            arn: "arn:aws:iam::123456789012:user/tester",
            userId: "AIDATEST",
          },
          roleArn: plans[0]!.roleArn,
          availableFunctionNames: plans.map((plan) => plan.functionName),
        }),
      });

      const result = JSON.parse(output[0] ?? "") as {
        preflight: { contactsAws: boolean; readOnly: boolean };
      };
      expect(result.preflight).toMatchObject({
        contactsAws: true,
        readOnly: true,
      });
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  it("runs deploy through an injected create function only", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "fusion-deploy-"));
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const sourceRoot = join(__dirname, "..", "examples");
    const expectedHash = "a".repeat(64);

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "deploy",
        workflowFile,
        "--source-root",
        sourceRoot,
        "--output-dir",
        outputDirectory,
        "--function-name",
        "sequential-validate-receipt-fused",
        "--expected-zip-sha256",
        expectedHash,
        "--approve-create",
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
        deployFunction: async (plan, approval) => {
          expect(plan.functionName)
            .toBe("sequential-validate-receipt-fused");
          expect(approval).toEqual({
            approveCreate: true,
            expectedZipSha256: expectedHash,
          });
          return {
            action: "created",
            functionName: plan.functionName,
            functionArn:
              "arn:aws:lambda:us-east-1:123456789012:function:sequential-validate-receipt-fused",
            version: "1",
            state: "Active",
            zipSha256: expectedHash,
          };
        },
      });

      expect(JSON.parse(output[0] ?? "").deployment).toMatchObject({
        action: "created",
        state: "Active",
      });
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  it("reads a JSON file and runs an injected version-pinned invocation", async () => {
    const output: string[] = [];
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const payloadFile = join(__dirname, "..", "examples", "test-event.json");

    await runCli([
      "node",
      "lambda-fusion",
      "invoke-test",
      workflowFile,
      "--function-name",
      "sequential-validate-receipt-fused",
      "--payload",
      payloadFile,
      "--expected-version",
      "1",
      "--approve-invoke",
    ], {
      writeOutput: (message) => output.push(message),
      writeError: () => undefined,
      invokeFunction: async (options) => {
        expect(options).toEqual({
          functionName: "sequential-validate-receipt-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: true,
          event: { orderId: "example-order-1" },
        });
        return {
          functionName: options.functionName,
          version: "1",
          statusCode: 200,
          payload: { processed: true },
          logs: "START\nREPORT\n",
        };
      },
    });

    expect(JSON.parse(output[0] ?? "").invocation).toEqual({
      functionName: "sequential-validate-receipt-fused",
      version: "1",
      statusCode: 200,
      payload: { processed: true },
      logs: "START\nREPORT\n",
    });
  });

  it("compares original and injected fused output exactly", async () => {
    const output: string[] = [];
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const payloadFile = join(__dirname, "..", "examples", "test-event.json");

    await runCli([
      "node",
      "lambda-fusion",
      "compare-output",
      workflowFile,
      "--source-root",
      join(__dirname, "..", "examples"),
      "--function-name",
      "sequential-validate-receipt-fused",
      "--payload",
      payloadFile,
      "--expected-version",
      "1",
      "--approve-invoke",
    ], {
      writeOutput: (message) => output.push(message),
      writeError: () => undefined,
      invokeFunction: async (options) => ({
        functionName: options.functionName,
        version: "1",
        statusCode: 200,
        payload: {
          orderId: "example-order-1",
          trace: ["validate", "charge", "receipt"],
          charged: true,
          receiptSent: true,
        },
        logs: "",
      }),
    });

    expect(JSON.parse(output[0] ?? "").comparison).toEqual({
      equivalent: true,
      functionName: "sequential-validate-receipt-fused",
      originalOutput: {
        orderId: "example-order-1",
        trace: ["validate", "charge", "receipt"],
        charged: true,
        receiptSent: true,
      },
      fusedOutput: {
        orderId: "example-order-1",
        trace: ["validate", "charge", "receipt"],
        charged: true,
        receiptSent: true,
      },
    });
  });

  it("benchmarks injected REPORT logs", async () => {
    const output: string[] = [];
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const payloadFile = join(__dirname, "..", "examples", "test-event.json");
    let invocationCount = 0;

    await runCli([
      "node",
      "lambda-fusion",
      "benchmark",
      workflowFile,
      "--function-name",
      "sequential-validate-receipt-fused",
      "--payload",
      payloadFile,
      "--expected-version",
      "1",
      "--samples",
      "5",
      "--approve-invoke",
    ], {
      writeOutput: (message) => output.push(message),
      writeError: () => undefined,
      invokeFunction: async (options) => {
        invocationCount += 1;
        return {
          functionName: options.functionName,
          version: "1",
          statusCode: 200,
          payload: {},
          logs:
            "REPORT RequestId: test\tDuration: 10.00 ms\tBilled Duration: 11 ms\tMemory Size: 128 MB\tMax Memory Used: 70 MB\t\n",
        };
      },
    });

    expect(invocationCount).toBe(5);
    expect(JSON.parse(output[0] ?? "").benchmark).toMatchObject({
      sampleCount: 5,
      durationMs: { median: 10 },
      classification: "observed-not-controlled-cold-warm",
    });
  });

  it("saves a controlled comparison benchmark report", async () => {
    const output: string[] = [];
    const outputDirectory = await mkdtemp(join(tmpdir(), "comparison-report-"));
    const reportFile = join(outputDirectory, "comparison.benchmark.json");
    const workflowFile = join(__dirname, "..", "examples", "sequential.yaml");
    const payloadFile = join(__dirname, "..", "examples", "test-event.json");
    const states = new Map<string, unknown>();
    const report =
      "REPORT RequestId: test\tDuration: 10.00 ms\tBilled Duration: 11 ms\tMemory Size: 128 MB\tMax Memory Used: 70 MB\t\n";

    try {
      await runCli([
        "node",
        "lambda-fusion",
        "benchmark-comparison",
        workflowFile,
        "--fused-function",
        "sequential-validate-receipt-fused",
        "--payload",
        payloadFile,
        "--expected-version",
        "1",
        "--samples",
        "2",
        "--report",
        reportFile,
        "--approve-invoke",
      ], {
        writeOutput: (message) => output.push(message),
        writeError: () => undefined,
        invokeFunction: async (options) => {
          let payload: unknown;
          if (options.functionName.includes("validate-original")) {
            payload = { ...options.event as object, trace: ["validate"] };
          } else if (options.functionName.includes("charge-original")) {
            payload = {
              ...options.event as object,
              trace: ["validate", "charge"],
              charged: true,
            };
          } else {
            payload = {
              orderId: "example-order-1",
              trace: ["validate", "charge", "receipt"],
              charged: true,
              receiptSent: true,
            };
          }
          states.set(options.functionName, payload);
          return {
            functionName: options.functionName,
            version: "1",
            statusCode: 200,
            payload,
            logs: report,
          };
        },
      });

      const persisted = JSON.parse(await readFile(reportFile, "utf8")) as {
        benchmark: { sampleCount: number; outputsEquivalent: boolean };
      };
      expect(persisted.benchmark).toMatchObject({
        sampleCount: 2,
        outputsEquivalent: true,
      });
      expect(JSON.parse(output[0] ?? "").benchmark.sampleCount).toBe(2);
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });
});
