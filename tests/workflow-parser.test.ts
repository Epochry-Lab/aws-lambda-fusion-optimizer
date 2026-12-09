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
