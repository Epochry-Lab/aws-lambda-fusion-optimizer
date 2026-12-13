import { join } from "node:path";

import {
  parseWorkflowFile,
  parseWorkflowYaml,
  WorkflowValidationError,
  workflowSchema,
} from "../src/parser/workflow-parser";

describe("workflowSchema", () => {
  it("accepts a workflow and supplies an empty dependency list", () => {
    const workflow = workflowSchema.parse({
      name: "order-processing",
      defaults: { coldStartMs: 100, invocationMs: 15 },
      steps: [{
        id: "validate",
        function: "validate-order",
        executionMs: 40,
      }],
    });

    expect(workflow.steps[0]?.dependsOn).toEqual([]);
    expect(workflow.handoff).toBe("output-to-event");
  });

  it("rejects a workflow without steps", () => {
    const result = workflowSchema.safeParse({
      name: "empty-workflow",
      defaults: { coldStartMs: 100, invocationMs: 15 },
      steps: [],
    });

    expect(result.success).toBe(false);
  });
});

describe("parseWorkflowYaml", () => {
  it("turns valid YAML text into a validated workflow", () => {
    const workflow = parseWorkflowYaml(`
      name: checkout
      defaults:
        coldStartMs: 100
        invocationMs: 15
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
    `);

    expect(workflow).toEqual({
      name: "checkout",
      defaults: { coldStartMs: 100, invocationMs: 15 },
      handoff: "output-to-event",
      steps: [
        {
          id: "validate",
          function: "validate-order",
          executionMs: 40,
          dependsOn: [],
        },
      ],
    });
  });

  it("explains schema validation failures", () => {
    expect(() =>
      parseWorkflowYaml(`
        name: checkout
        defaults:
          coldStartMs: 100
          invocationMs: 15
        steps:
          - id: validate
      `),
    ).toThrow("steps[0].function");
  });

  it("rejects negative timing measurements", () => {
    expect(() =>
      parseWorkflowYaml(`
        name: invalid-timing
        defaults:
          coldStartMs: -1
          invocationMs: 15
        steps:
          - id: validate
            function: validate-order
            executionMs: 40
      `),
    ).toThrow("defaults.coldStartMs");
  });

  it("validates local source handler metadata", () => {
    const workflow = parseWorkflowYaml(`
      name: source-handler
      defaults: { coldStartMs: 100, invocationMs: 15 }
      handoff: output-to-event
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
          source:
            module: functions/validate/index.js
            export: handler
    `);

    expect(workflow.steps[0]?.source).toEqual({
      module: "functions/validate/index.js",
      export: "handler",
    });
  });

  it("rejects an invalid source export name", () => {
    expect(() => parseWorkflowYaml(`
      name: invalid-source
      defaults: { coldStartMs: 100, invocationMs: 15 }
      steps:
        - id: validate
          function: validate-order
          executionMs: 40
          source:
            module: functions/validate/index.js
            export: not-a-valid-export
    `)).toThrow("Source export must be a valid JavaScript identifier");
  });

  it("applies safe Lambda deployment defaults", () => {
    const workflow = parseWorkflowYaml(`
      name: deployable
      defaults: { coldStartMs: 100, invocationMs: 15 }
      deployment:
        region: us-east-1
        roleArn: arn:aws:iam::123456789012:role/lambda-fusion
      steps:
        - id: first
          function: first-function
          executionMs: 10
    `);

    expect(workflow.deployment).toEqual({
      region: "us-east-1",
      roleArn: "arn:aws:iam::123456789012:role/lambda-fusion",
      runtime: "nodejs22.x",
      architecture: "arm64",
      timeoutSeconds: 30,
      memoryMb: 128,
    });
  });

  it("rejects deployment settings outside Lambda limits", () => {
    expect(() => parseWorkflowYaml(`
      name: invalid-deployment
      defaults: { coldStartMs: 100, invocationMs: 15 }
      deployment:
        region: not-a-region
        roleArn: not-an-arn
        timeoutSeconds: 901
        memoryMb: 64
      steps:
        - id: first
          function: first-function
          executionMs: 10
    `)).toThrow("deployment.region");
  });

  it("distinguishes invalid YAML syntax", () => {
    expect(() => parseWorkflowYaml("name: [checkout"))
      .toThrow(WorkflowValidationError);
    expect(() => parseWorkflowYaml("name: [checkout"))
      .toThrow("Workflow contains invalid YAML");
  });
});

describe("parseWorkflowFile", () => {
  it("reads and validates a workflow file from disk", async () => {
    const filePath = join(__dirname, "fixtures", "minimal-workflow.yaml");

    await expect(parseWorkflowFile(filePath)).resolves.toMatchObject({
      name: "minimal-workflow",
    });
  });
});
