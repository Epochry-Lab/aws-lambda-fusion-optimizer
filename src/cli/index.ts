#!/usr/bin/env node

import { Command } from "commander";

import { WorkflowGraph } from "../graph/workflow-graph";
import { findFusionGroups } from "../optimizer/fusion-engine";
import { parseWorkflowFile } from "../parser/workflow-parser";

export interface CliDependencies {
  readonly writeOutput: (message: string) => void;
  readonly writeError: (message: string) => void;
}

const defaultDependencies: CliDependencies = {
  writeOutput: (message) => console.log(message),
  writeError: (message) => console.error(message),
};

export function createProgram(
  dependencies: CliDependencies = defaultDependencies,
): Command {
  const program = new Command();

  program
    .name("lambda-fusion")
    .description("Find safe AWS Lambda fusion candidates in a workflow")
    .showHelpAfterError();

  program
    .command("optimize")
    .description("Analyze a workflow YAML file")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .action(async (workflowFile: string) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph);

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          fusionGroups: groups.map((group) => ({
            steps: group.steps.map((step) => step.id),
            functions: group.steps.map((step) => step.function),
            originalResponseMs: group.originalResponseMs,
            fusedResponseMs: group.fusedResponseMs,
            estimatedSavingsMs: group.estimatedSavingsMs,
          })),
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program.exitOverride();
  return program;
}

export async function runCli(
  args: readonly string[] = process.argv,
  dependencies?: CliDependencies,
): Promise<void> {
  await createProgram(dependencies).parseAsync(args);
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (require.main === module) {
  void runCli();
}
