import { join } from "node:path";

import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowFile } from "../src/parser/workflow-parser";

const examplesDirectory = join(__dirname, "..", "examples");

describe.each([
  {
    file: "sequential.yaml",
    workflowName: "sequential",
    expectedGroups: [["validate", "charge", "receipt"]],
  },
  {
    file: "fanout.yaml",
    workflowName: "fanout",
    expectedGroups: [],
  },
  {
    file: "conditional.yaml",
    workflowName: "conditional",
    expectedGroups: [],
  },
])("example workflow $file", ({ file, workflowName, expectedGroups }) => {
  it("runs through the complete analysis pipeline", async () => {
    const workflow = await parseWorkflowFile(join(examplesDirectory, file));
    const graph = new WorkflowGraph(workflow);
    const groups = findFusionGroups(graph);

    expect(workflow.name).toBe(workflowName);
    expect(groups.map((group) => group.steps.map((step) => step.id)))
      .toEqual(expectedGroups);
  });
});
