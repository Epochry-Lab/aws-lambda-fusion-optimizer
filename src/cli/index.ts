#!/usr/bin/env node

import { Command } from "commander";
import { readFile, writeFile } from "node:fs/promises";

import {
  benchmarkObservedInvocations,
  benchmarkControlledComparison,
  compareFusionGroupOutput,
} from "../benchmark/benchmark-runner";
import {
  createLambdaDeploymentPlans,
  cleanupLambdaManifest,
  deployNewLambdaFunction,
  invokeDeployedLambda,
  preflightLambdaDeployment,
  type AwsPreflightResult,
  type LambdaDeploymentResult,
  type LambdaInvocationResult,
  type LambdaDeploymentPlan,
  type LambdaCleanupManifest,
} from "../aws/lambda-deployer";
import {
  analyzeStateMachine,
  canonicalDefinitionHash,
  parseStateMachineDefinition,
  rewriteStateMachine,
  type AslFusionRewrite,
} from "../aws/step-functions";
import {
  benchmarkStateMachineAliases,
  cleanupStateMachineManifest,
  createStateMachineDeploymentPlan,
  deployStateMachine,
  importStateMachineDefinition,
  preflightStateMachinePlan,
  type StateMachineBenchmarkResult,
  type StateMachineDeploymentPlan,
  type StateMachineManifest,
} from "../aws/state-machine-deployer";
import {
  generateFusionHandlers,
  generateOriginalHandlers,
  createOriginalFunctionName,
} from "../generator/code-generator";
import { WorkflowGraph } from "../graph/workflow-graph";
import { findFusionGroups } from "../optimizer/fusion-engine";
import { parseWorkflowFile } from "../parser/workflow-parser";

export interface CliDependencies {
  readonly writeOutput: (message: string) => void;
  readonly writeError: (message: string) => void;
  readonly preflightDeployment?: (
    plans: readonly LambdaDeploymentPlan[],
  ) => Promise<AwsPreflightResult>;
  readonly deployFunction?: (
    plan: LambdaDeploymentPlan,
    approval: {
      readonly approveCreate: boolean;
      readonly expectedZipSha256: string;
    },
  ) => Promise<LambdaDeploymentResult>;
  readonly invokeFunction?: (options: {
    readonly functionName: string;
    readonly region: string;
    readonly expectedVersion: string;
    readonly approveInvoke: boolean;
    readonly event: unknown;
  }) => Promise<LambdaInvocationResult>;
  readonly preflightStateMachine?: (
    plan: StateMachineDeploymentPlan,
  ) => Promise<{ contactsAws: true; readOnly: true; nameAvailable: true }>;
  readonly deployStateMachine?: (
    plan: StateMachineDeploymentPlan,
    approval: { approveCreate: boolean; expectedDefinitionSha256: string },
  ) => Promise<StateMachineManifest>;
  readonly benchmarkStateMachines?: (options: {
    sampleCount: number;
    input: unknown;
    originalAliasArn: string;
    optimizedAliasArn: string;
    originalTransitionCount: number;
    optimizedTransitionCount: number;
    region: string;
  }) => Promise<StateMachineBenchmarkResult>;
  readonly cleanupStateMachine?: (
    manifest: StateMachineManifest,
    approval: { approveDelete: boolean; expectedDefinitionSha256: string },
  ) => Promise<void>;
  readonly cleanupLambdas?: (
    manifest: LambdaCleanupManifest,
    approval: { approveDelete: boolean },
  ) => Promise<void>;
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
    .option(
      "--min-improvement <percent>",
      "minimum estimated percentage improvement",
      parseImprovementPercent,
      0,
    )
    .action(async (
      workflowFile: string,
      options: { minImprovement: number },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph).filter(
          (group) => group.estimatedImprovementPercent
            >= options.minImprovement,
        );

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          minimumImprovementPercent: options.minImprovement,
          fusionGroups: groups.map((group) => ({
            proposedFunctionName: group.proposedFunctionName,
            steps: group.steps.map((step) => step.id),
            functions: group.steps.map((step) => step.function),
            sources: group.steps.map((step) => step.source ?? null),
            selectionReason: group.selectionReason,
            originalResponseMs: group.originalResponseMs,
            fusedResponseMs: group.fusedResponseMs,
            estimatedSavingsMs: group.estimatedSavingsMs,
            estimatedImprovementPercent:
              roundPercentage(group.estimatedImprovementPercent),
          })),
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("analyze-state-machine")
    .description("Analyze a local Amazon States Language JSON definition")
    .argument("<definition-file>", "path to the state-machine JSON file")
    .action(async (definitionFile: string) => {
      try {
        const definition = parseStateMachineDefinition(JSON.parse(
          await readFile(definitionFile, "utf8"),
        ) as unknown);
        dependencies.writeOutput(JSON.stringify({
          definitionSha256: canonicalDefinitionHash(definition),
          analysis: analyzeStateMachine(definition),
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("import-state-machine")
    .description("Read one AWS state-machine definition without modifying it")
    .argument("<state-machine-arn>", "AWS Step Functions state-machine ARN")
    .requiredOption("--region <region>", "AWS region")
    .requiredOption("--output <file>", "ignored imported definition JSON path")
    .action(async (
      stateMachineArn: string,
      options: { region: string; output: string },
    ) => {
      try {
        const imported = await importStateMachineDefinition(
          stateMachineArn,
          options.region,
        );
        const result = {
          name: imported.name,
          definitionSha256: canonicalDefinitionHash(imported.definition),
          definition: imported.definition,
          analysis: analyzeStateMachine(imported.definition),
        };
        await writeFile(options.output, JSON.stringify(result, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(result, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("rewrite-state-machine")
    .description("Apply reviewed safe fusion rewrites to local ASL JSON")
    .argument("<definition-file>", "path to the state-machine JSON file")
    .requiredOption("--rewrites <file>", "path to reviewed rewrite JSON")
    .requiredOption("--output <file>", "path for rewritten definition JSON")
    .action(async (
      definitionFile: string,
      options: { rewrites: string; output: string },
    ) => {
      try {
        const definition = parseStateMachineDefinition(JSON.parse(
          await readFile(definitionFile, "utf8"),
        ) as unknown);
        const rewrites = JSON.parse(
          await readFile(options.rewrites, "utf8"),
        ) as AslFusionRewrite[];
        if (!Array.isArray(rewrites)) {
          throw new Error("Rewrite file must contain a JSON array");
        }
        const rewritten = rewriteStateMachine(definition, rewrites);
        const output = {
          sourceDefinitionSha256: canonicalDefinitionHash(definition),
          optimizedDefinitionSha256: canonicalDefinitionHash(rewritten),
          definition: rewritten,
        };
        await writeFile(options.output, JSON.stringify(output, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(output, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("plan-state-machine")
    .description("Create and preflight a separate state-machine deployment plan")
    .argument("<definition-file>", "raw ASL JSON or rewrite output JSON")
    .requiredOption("--name <name>", "source workflow name")
    .requiredOption("--region <region>", "AWS region")
    .requiredOption("--role-arn <arn>", "Step Functions execution role ARN")
    .requiredOption("--report <file>", "ignored deployment-plan JSON path")
    .option("--alias <name>", "new state-machine alias", "TEST")
    .action(async (
      definitionFile: string,
      options: {
        name: string;
        region: string;
        roleArn: string;
        report: string;
        alias: string;
      },
    ) => {
      try {
        const loaded = JSON.parse(await readFile(definitionFile, "utf8")) as unknown;
        const definition = parseStateMachineDefinition(
          isDefinitionWrapper(loaded) ? loaded.definition : loaded,
        );
        const plan = createStateMachineDeploymentPlan({
          sourceName: options.name,
          definition,
          region: options.region,
          roleArn: options.roleArn,
          aliasName: options.alias,
        });
        const preflight = await (
          dependencies.preflightStateMachine ?? preflightStateMachinePlan
        )(plan);
        const report = { plan, preflight };
        await writeFile(options.report, JSON.stringify(report, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(report, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("deploy-state-machine")
    .description("Create a separate versioned state machine and alias")
    .argument("<plan-file>", "saved state-machine plan JSON")
    .requiredOption("--expected-definition-sha256 <hash>", "approved definition hash")
    .requiredOption("--manifest <file>", "ignored resource manifest JSON path")
    .option("--approve-create", "approve creating AWS resources", false)
    .action(async (
      planFile: string,
      options: {
        expectedDefinitionSha256: string;
        manifest: string;
        approveCreate: boolean;
      },
    ) => {
      try {
        const loaded = JSON.parse(await readFile(planFile, "utf8")) as {
          plan?: StateMachineDeploymentPlan;
        } & Partial<StateMachineDeploymentPlan>;
        const plan = loaded.plan ?? loaded as StateMachineDeploymentPlan;
        const manifest = await (
          dependencies.deployStateMachine ?? deployStateMachine
        )(plan, {
          approveCreate: options.approveCreate,
          expectedDefinitionSha256: options.expectedDefinitionSha256,
        });
        await writeFile(options.manifest, JSON.stringify(manifest, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(manifest, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("benchmark-state-machines")
    .description("Benchmark original and optimized state-machine aliases")
    .requiredOption("--original-alias-arn <arn>", "original alias ARN")
    .requiredOption("--optimized-alias-arn <arn>", "optimized alias ARN")
    .requiredOption("--payload <file>", "JSON input file")
    .requiredOption("--report <file>", "ignored benchmark JSON path")
    .requiredOption("--original-transitions <count>", "original transitions", parsePositiveInteger)
    .requiredOption("--optimized-transitions <count>", "optimized transitions", parsePositiveInteger)
    .option("--samples <count>", "samples per variant", parseComparisonSampleCount, 5)
    .option("--approve-execute", "approve state-machine executions", false)
    .action(async (options: {
      originalAliasArn: string;
      optimizedAliasArn: string;
      payload: string;
      report: string;
      originalTransitions: number;
      optimizedTransitions: number;
      samples: number;
      approveExecute: boolean;
    }) => {
      try {
        if (!options.approveExecute) throw new Error("Benchmark requires --approve-execute");
        const benchmark = dependencies.benchmarkStateMachines
          ?? ((benchmarkOptions) => benchmarkStateMachineAliases(benchmarkOptions));
        const result = await benchmark({
          sampleCount: options.samples,
          input: JSON.parse(await readFile(options.payload, "utf8")) as unknown,
          originalAliasArn: options.originalAliasArn,
          optimizedAliasArn: options.optimizedAliasArn,
          originalTransitionCount: options.originalTransitions,
          optimizedTransitionCount: options.optimizedTransitions,
          region: inferRegionFromArn(options.optimizedAliasArn),
        });
        await writeFile(options.report, JSON.stringify(result, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(result, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("cleanup-state-machine")
    .description("Delete only resources listed in an exact saved manifest")
    .argument("<manifest-file>", "saved state-machine manifest JSON")
    .requiredOption("--expected-definition-sha256 <hash>", "manifest definition hash")
    .option("--approve-delete", "approve alias and state-machine deletion", false)
    .action(async (
      manifestFile: string,
      options: { expectedDefinitionSha256: string; approveDelete: boolean },
    ) => {
      try {
        const manifest = JSON.parse(
          await readFile(manifestFile, "utf8"),
        ) as StateMachineManifest;
        const cleanup = dependencies.cleanupStateMachine
          ?? ((savedManifest, approval) => cleanupStateMachineManifest(
            savedManifest,
            approval,
          ));
        await cleanup(manifest, {
          approveDelete: options.approveDelete,
          expectedDefinitionSha256: options.expectedDefinitionSha256,
        });

  program
        .command("cleanup-lambdas")
        .description("Delete only Lambda names listed in an exact saved manifest")
        .argument("<manifest-file>", "saved Lambda cleanup manifest JSON")
        .option("--approve-delete", "approve deleting listed Lambdas", false)
        .action(async (
          manifestFile: string,
          options: { approveDelete: boolean },
        ) => {
          try {
            const manifest = JSON.parse(
              await readFile(manifestFile, "utf8"),
            ) as LambdaCleanupManifest;
            const cleanup = dependencies.cleanupLambdas
              ?? ((savedManifest, approval) => cleanupLambdaManifest(
                savedManifest,
                approval,
              ));
            await cleanup(manifest, { approveDelete: options.approveDelete });
            dependencies.writeOutput(JSON.stringify({ deleted: true }, null, 2));
          } catch (error) {
            dependencies.writeError(getErrorMessage(error));
            process.exitCode = 1;
          }
        });
        dependencies.writeOutput(JSON.stringify({ deleted: true }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("generate")
    .description("Generate runnable local fused handlers")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .requiredOption(
      "--source-root <directory>",
      "root directory for source.module paths",
    )
    .requiredOption(
      "--output-dir <directory>",
      "directory for generated handlers",
    )
    .option(
      "--min-improvement <percent>",
      "minimum estimated percentage improvement",
      parseImprovementPercent,
      0,
    )
    .option("--zip", "create an AWS Lambda deployment ZIP", false)
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        outputDir: string;
        minImprovement: number;
        zip: boolean;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph).filter(
          (group) => group.estimatedImprovementPercent
            >= options.minImprovement,
        );
        const artifacts = await generateFusionHandlers(
          groups,
          options.sourceRoot,
          options.outputDir,
          { zip: options.zip },
        );

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          generatedHandlers: artifacts,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("plan-deployment")
    .description("Generate ZIPs and print a create-only AWS deployment plan")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .requiredOption(
      "--source-root <directory>",
      "root directory for source.module paths",
    )
    .requiredOption(
      "--output-dir <directory>",
      "directory for generated handlers and ZIPs",
    )
    .option(
      "--min-improvement <percent>",
      "minimum estimated percentage improvement",
      parseImprovementPercent,
      0,
    )
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        outputDir: string;
        minImprovement: number;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph).filter(
          (group) => group.estimatedImprovementPercent
            >= options.minImprovement,
        );
        const artifacts = await generateFusionHandlers(
          groups,
          options.sourceRoot,
          options.outputDir,
          { zip: true },
        );
        const plans = await createLambdaDeploymentPlans(
          artifacts,
          workflow.deployment,
        );

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          contactsAws: false,
          deploymentPlans: plans,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("plan-original-deployment")
    .description("Generate and preflight create-only original Lambda plans")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .requiredOption("--source-root <directory>", "root for source modules")
    .requiredOption("--output-dir <directory>", "artifact output directory")
    .requiredOption("--report <file>", "ignored JSON plan report path")
    .option("--name-suffix <suffix>", "suffix for comparison Lambda names")
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        outputDir: string;
        report: string;
        nameSuffix?: string;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const artifacts = await generateOriginalHandlers(
          workflow,
          options.sourceRoot,
          options.outputDir,
          options.nameSuffix === undefined
            ? { zip: true }
            : { zip: true, nameSuffix: options.nameSuffix },
        );
        const plans = await createLambdaDeploymentPlans(
          artifacts,
          workflow.deployment,
        );
        const preflight = await (
          dependencies.preflightDeployment ?? preflightLambdaDeployment
        )(plans);
        const report = {
          workflow: workflow.name,
          generatedAt: new Date().toISOString(),
          deploymentPlans: plans,
          preflight,
        };
        await writeFile(options.report, JSON.stringify(report, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(report, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("preflight-deployment")
    .description("Run strict read-only AWS checks for a deployment plan")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .requiredOption(
      "--source-root <directory>",
      "root directory for source.module paths",
    )
    .requiredOption(
      "--output-dir <directory>",
      "directory for generated handlers and ZIPs",
    )
    .option(
      "--min-improvement <percent>",
      "minimum estimated percentage improvement",
      parseImprovementPercent,
      0,
    )
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        outputDir: string;
        minImprovement: number;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph).filter(
          (group) => group.estimatedImprovementPercent
            >= options.minImprovement,
        );
        const artifacts = await generateFusionHandlers(
          groups,
          options.sourceRoot,
          options.outputDir,
          { zip: true },
        );
        const plans = await createLambdaDeploymentPlans(
          artifacts,
          workflow.deployment,
        );
        const preflight = await (
          dependencies.preflightDeployment ?? preflightLambdaDeployment
        )(plans);

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          deploymentPlans: plans,
          preflight,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("deploy")
    .description("Create one new Lambda after explicit hash approval")
    .argument("<workflow-file>", "path to the workflow YAML file")
    .requiredOption("--source-root <directory>", "root for source modules")
    .requiredOption("--output-dir <directory>", "artifact output directory")
    .requiredOption(
      "--function-name <name>",
      "exact proposed function to create",
    )
    .requiredOption(
      "--expected-zip-sha256 <hash>",
      "exact approved ZIP SHA-256 from plan-deployment",
    )
    .option("--approve-create", "approve creating a new Lambda", false)
    .option(
      "--min-improvement <percent>",
      "minimum estimated percentage improvement",
      parseImprovementPercent,
      0,
    )
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        outputDir: string;
        functionName: string;
        expectedZipSha256: string;
        approveCreate: boolean;
        minImprovement: number;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        const graph = new WorkflowGraph(workflow);
        const groups = findFusionGroups(graph).filter(
          (group) => group.estimatedImprovementPercent
            >= options.minImprovement,
        );
        const selectedGroup = groups.find(
          (group) => group.proposedFunctionName === options.functionName,
        );
        if (selectedGroup === undefined) {
          throw new Error(
            `Approved function is not an accepted fusion candidate: "${options.functionName}"`,
          );
        }
        const artifacts = await generateFusionHandlers(
          [selectedGroup],
          options.sourceRoot,
          options.outputDir,
          { zip: true },
        );
        const [plan] = await createLambdaDeploymentPlans(
          artifacts,
          workflow.deployment,
        );
        if (plan === undefined) {
          throw new Error("No deployment plan was produced");
        }
        const deploy = dependencies.deployFunction ?? (
          (deploymentPlan, approval) => deployNewLambdaFunction(
            deploymentPlan,
            approval,
          )
        );
        const result = await deploy(plan, {
          approveCreate: options.approveCreate,
          expectedZipSha256: options.expectedZipSha256,
        });

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          deployment: result,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("invoke-test")
    .description("Invoke one exact published Lambda version with a JSON event")
    .argument("<workflow-file>", "workflow containing the AWS region")
    .requiredOption("--function-name <name>", "deployed Lambda function name")
    .requiredOption("--payload <file>", "path to a JSON test-event file")
    .requiredOption(
      "--expected-version <version>",
      "exact published Lambda version",
    )
    .option("--approve-invoke", "approve executing the Lambda", false)
    .action(async (
      workflowFile: string,
      options: {
        functionName: string;
        payload: string;
        expectedVersion: string;
        approveInvoke: boolean;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        if (workflow.deployment === undefined) {
          throw new Error("Workflow deployment settings are required");
        }
        const event = JSON.parse(
          await readFile(options.payload, "utf8"),
        ) as unknown;
        const invoke = dependencies.invokeFunction ?? invokeDeployedLambda;
        const result = await invoke({
          functionName: options.functionName,
          region: workflow.deployment.region,
          expectedVersion: options.expectedVersion,
          approveInvoke: options.approveInvoke,
          event,
        });

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          invocation: result,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("compare-output")
    .description("Compare original local handlers with one deployed version")
    .argument("<workflow-file>", "workflow containing source and deployment data")
    .requiredOption("--source-root <directory>", "root for original sources")
    .requiredOption("--function-name <name>", "deployed fused function name")
    .requiredOption("--payload <file>", "path to a JSON test-event file")
    .requiredOption(
      "--expected-version <version>",
      "exact published Lambda version",
    )
    .option("--approve-invoke", "approve executing the Lambda", false)
    .action(async (
      workflowFile: string,
      options: {
        sourceRoot: string;
        functionName: string;
        payload: string;
        expectedVersion: string;
        approveInvoke: boolean;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        if (workflow.deployment === undefined) {
          throw new Error("Workflow deployment settings are required");
        }
        const group = findFusionGroups(new WorkflowGraph(workflow)).find(
          (candidate) => candidate.proposedFunctionName === options.functionName,
        );
        if (group === undefined) {
          throw new Error(
            `Function is not an accepted fusion candidate: "${options.functionName}"`,
          );
        }
        const event = JSON.parse(
          await readFile(options.payload, "utf8"),
        ) as unknown;
        const invoke = dependencies.invokeFunction ?? invokeDeployedLambda;
        const comparison = await compareFusionGroupOutput(
          group,
          options.sourceRoot,
          event,
          async (invocationEvent) => (
            await invoke({
              functionName: options.functionName,
              region: workflow.deployment!.region,
              expectedVersion: options.expectedVersion,
              approveInvoke: options.approveInvoke,
              event: invocationEvent,
            })
          ).payload,
        );

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          comparison,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("benchmark")
    .description("Collect observed REPORT metrics from exact Lambda version")
    .argument("<workflow-file>", "workflow containing deployment data")
    .requiredOption("--function-name <name>", "deployed fused function name")
    .requiredOption("--payload <file>", "path to a JSON test-event file")
    .requiredOption(
      "--expected-version <version>",
      "exact published Lambda version",
    )
    .option(
      "--samples <count>",
      "number of immediate observed invocations",
      parseSampleCount,
      5,
    )
    .option("--approve-invoke", "approve benchmark invocations", false)
    .action(async (
      workflowFile: string,
      options: {
        functionName: string;
        payload: string;
        expectedVersion: string;
        samples: number;
        approveInvoke: boolean;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        if (workflow.deployment === undefined) {
          throw new Error("Workflow deployment settings are required");
        }
        const group = findFusionGroups(new WorkflowGraph(workflow)).find(
          (candidate) => candidate.proposedFunctionName === options.functionName,
        );
        if (group === undefined) {
          throw new Error(
            `Function is not an accepted fusion candidate: "${options.functionName}"`,
          );
        }
        const event = JSON.parse(
          await readFile(options.payload, "utf8"),
        ) as unknown;
        const invoke = dependencies.invokeFunction ?? invokeDeployedLambda;
        const benchmark = await benchmarkObservedInvocations(
          options.samples,
          group.fusedResponseMs,
          async () => invoke({
            functionName: options.functionName,
            region: workflow.deployment!.region,
            expectedVersion: options.expectedVersion,
            approveInvoke: options.approveInvoke,
            event,
          }),
        );

        dependencies.writeOutput(JSON.stringify({
          workflow: workflow.name,
          functionName: options.functionName,
          version: options.expectedVersion,
          benchmark,
        }, null, 2));
      } catch (error) {
        dependencies.writeError(getErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program
    .command("benchmark-comparison")
    .description("Compare original sequential Lambdas with fused Lambda")
    .argument("<workflow-file>", "workflow containing deployment data")
    .requiredOption("--fused-function <name>", "deployed fused function name")
    .requiredOption("--payload <file>", "path to a JSON test-event file")
    .requiredOption(
      "--expected-version <version>",
      "published version used by all comparison functions",
    )
    .requiredOption("--report <file>", "ignored detailed benchmark JSON path")
    .option("--original-name-suffix <suffix>", "suffix used by original Lambdas")
    .option(
      "--samples <count>",
      "number of samples per variant",
      parseComparisonSampleCount,
      5,
    )
    .option("--approve-invoke", "approve benchmark invocations", false)
    .action(async (
      workflowFile: string,
      options: {
        fusedFunction: string;
        payload: string;
        expectedVersion: string;
        report: string;
        originalNameSuffix?: string;
        samples: number;
        approveInvoke: boolean;
      },
    ) => {
      try {
        const workflow = await parseWorkflowFile(workflowFile);
        if (workflow.deployment === undefined) {
          throw new Error("Workflow deployment settings are required");
        }
        const event = JSON.parse(
          await readFile(options.payload, "utf8"),
        ) as unknown;
        const invoke = dependencies.invokeFunction ?? invokeDeployedLambda;
        const originalFunctionNames = workflow.steps.map((step) =>
          createOriginalFunctionName(
            workflow.name,
            step.id,
            options.originalNameSuffix,
          ),
        );
        const invokeObserved = async (
          functionName: string,
          invocationEvent: unknown,
        ) => {
          const result = await invoke({
            functionName,
            region: workflow.deployment!.region,
            expectedVersion: options.expectedVersion,
            approveInvoke: options.approveInvoke,
            event: invocationEvent,
          });
          return { payload: result.payload, logs: result.logs };
        };
        const benchmark = await benchmarkControlledComparison(
          options.samples,
          event,
          originalFunctionNames,
          invokeObserved,
          (invocationEvent) => invokeObserved(
            options.fusedFunction,
            invocationEvent,
          ),
        );
        const report = {
          workflow: workflow.name,
          generatedAt: new Date().toISOString(),
          originalFunctionNames,
          fusedFunctionName: options.fusedFunction,
          version: options.expectedVersion,
          benchmark,
        };
        await writeFile(options.report, JSON.stringify(report, null, 2), "utf8");
        dependencies.writeOutput(JSON.stringify(report, null, 2));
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

function parseImprovementPercent(value: string): number {
  const percent = Number(value);

  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error("Minimum improvement must be between 0 and 100");
  }

  return percent;
}

function parseSampleCount(value: string): number {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error("Sample count must be an integer from 1 through 100");
  }

  return count;
}

function parseComparisonSampleCount(value: string): number {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error("Comparison sample count must be from 1 through 20");
  }

  return count;
}

function parsePositiveInteger(value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error("Value must be a positive integer");
  }
  return number;
}

function isDefinitionWrapper(value: unknown): value is { definition: unknown } {
  return typeof value === "object"
    && value !== null
    && "definition" in value;
}

function inferRegionFromArn(arn: string): string {
  const region = arn.split(":")[3];
  if (region === undefined || region === "") {
    throw new Error(`Cannot infer AWS region from ARN: "${arn}"`);
  }
  return region;
}

function roundPercentage(value: number): number {
  return Math.round(value * 100) / 100;
}

if (require.main === module) {
  void runCli();
}
