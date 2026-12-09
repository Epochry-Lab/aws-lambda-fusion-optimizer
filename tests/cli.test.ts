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
      fusionGroups: [{
        steps: ["validate", "charge", "receipt"],
        functions: ["validate-order", "charge-payment", "send-receipt"],
        originalResponseMs: 495,
        fusedResponseMs: 265,
        estimatedSavingsMs: 230,
      }],
    });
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
});
