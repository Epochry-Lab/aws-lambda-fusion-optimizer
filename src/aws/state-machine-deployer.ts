import { randomUUID } from "node:crypto";
import {
  CreateStateMachineAliasCommand,
  CreateStateMachineCommand,
  DeleteStateMachineAliasCommand,
  DeleteStateMachineCommand,
  DescribeExecutionCommand,
  DescribeStateMachineCommand,
  ListStateMachinesCommand,
  SFNClient,
  StartExecutionCommand,
} from "@aws-sdk/client-sfn";

import {
  canonicalDefinitionHash,
  parseStateMachineDefinition,
  type StateMachineDefinition,
} from "./step-functions";

export interface StateMachineDeploymentPlan {
  readonly action: "create";
  readonly name: string;
  readonly region: string;
  readonly aliasName: string;
  readonly roleArn: string;
  readonly definition: StateMachineDefinition;
  readonly definitionSha256: string;
}

export interface StateMachineManifest {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly region: string;
  readonly stateMachineArn: string;
  readonly versionArn: string;
  readonly aliasArn: string;
  readonly definitionSha256: string;
  readonly createdAt: string;
}

export interface StateMachineBenchmarkResult {
  readonly sampleCount: number;
  readonly outputsEquivalent: true;
  readonly originalDurationMs: StateMachineMetricSummary;
  readonly optimizedDurationMs: StateMachineMetricSummary;
  readonly medianSavingsMs: number;
  readonly medianImprovementPercent: number;
  readonly estimatedTransitionsPerExecution: {
    readonly original: number;
    readonly optimized: number;
  };
  readonly estimatedCostUsdPer1000Executions: {
    readonly original: number;
    readonly optimized: number;
    readonly savings: number;
  };
}

export interface StateMachineMetricSummary {
  readonly min: number;
  readonly median: number;
  readonly max: number;
  readonly average: number;
}

export interface StateMachineClients {
  readonly exists: (name: string) => Promise<boolean>;
  readonly getDefinition: (
    stateMachineArn: string,
  ) => Promise<{ name: string | undefined; definition: string | undefined }>;
  readonly create: (
    plan: StateMachineDeploymentPlan,
  ) => Promise<{
    stateMachineArn: string | undefined;
    versionArn: string | undefined;
  }>;
  readonly createAlias: (
    aliasName: string,
    versionArn: string,
  ) => Promise<{ aliasArn: string | undefined }>;
  readonly startExecution: (
    aliasArn: string,
    input: string,
    name: string,
  ) => Promise<{
    executionArn: string | undefined;
    startDate: Date | undefined;
  }>;
  readonly describeExecution: (executionArn: string) => Promise<{
    status: string | undefined;
    output: string | undefined;
    error: string | undefined;
    cause: string | undefined;
    startDate: Date | undefined;
    stopDate: Date | undefined;
  }>;
  readonly deleteAlias: (aliasArn: string) => Promise<void>;
  readonly deleteStateMachine: (stateMachineArn: string) => Promise<void>;
}

export class StateMachineDeploymentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StateMachineDeploymentError";
  }
}

export function createStateMachineDeploymentPlan(options: {
  readonly sourceName: string;
  readonly definition: StateMachineDefinition;
  readonly region: string;
  readonly roleArn: string;
  readonly aliasName?: string;
}): StateMachineDeploymentPlan {
  const name = sanitizeName(`${options.sourceName}-fusion-optimized`);
  return {
    action: "create",
    name,
    aliasName: sanitizeName(options.aliasName ?? "TEST"),
    region: options.region,
    roleArn: options.roleArn,
    definition: options.definition,
    definitionSha256: canonicalDefinitionHash(options.definition),
  };
}

export async function preflightStateMachinePlan(
  plan: StateMachineDeploymentPlan,
  clients?: StateMachineClients,
): Promise<{ contactsAws: true; readOnly: true; nameAvailable: true }> {
  const client = clients ?? createStateMachineClients(plan.region);
  try {
    if (await client.exists(plan.name)) {
      throw new StateMachineDeploymentError(
        `State machine already exists: "${plan.name}"`,
      );
    }

    return { contactsAws: true, readOnly: true, nameAvailable: true };
  } catch (error) {
    if (error instanceof StateMachineDeploymentError) throw error;
    throw new StateMachineDeploymentError(
      `State machine preflight failed: ${message(error)}`,
      { cause: error },
    );
  }
}

export async function importStateMachineDefinition(
  stateMachineArn: string,
  region: string,
  clients?: StateMachineClients,
): Promise<{ name: string; definition: StateMachineDefinition }> {
  const client = clients ?? createStateMachineClients(region);
  const imported = await client.getDefinition(stateMachineArn);
  if (imported.name === undefined || imported.definition === undefined) {
    throw new StateMachineDeploymentError(
      "DescribeStateMachine response did not include name and definition",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(imported.definition) as unknown;
  } catch (error) {
    throw new StateMachineDeploymentError(
      "Imported state-machine definition was not valid JSON",
      { cause: error },
    );
  }
  return {
    name: imported.name,
    definition: parseStateMachineDefinition(value),
  };
}

export async function deployStateMachine(
  plan: StateMachineDeploymentPlan,
  approval: {
    readonly approveCreate: boolean;
    readonly expectedDefinitionSha256: string;
  },
  clients?: StateMachineClients,
): Promise<StateMachineManifest> {
  if (!approval.approveCreate) {
    throw new StateMachineDeploymentError(
      "Creating a state machine requires explicit approval",
    );
  }
  if (approval.expectedDefinitionSha256 !== plan.definitionSha256) {
    throw new StateMachineDeploymentError(
      "Approved definition SHA-256 does not match the deployment plan",
    );
  }
  const client = clients ?? createStateMachineClients(plan.region);
  await preflightStateMachinePlan(plan, client);
  try {
    const created = await client.create(plan);
    if (created.stateMachineArn === undefined || created.versionArn === undefined) {
      throw new StateMachineDeploymentError(
        "CreateStateMachine response did not include state-machine and version ARNs",
      );
    }
    const alias = await client.createAlias(plan.aliasName, created.versionArn);
    if (alias.aliasArn === undefined) {
      throw new StateMachineDeploymentError(
        "CreateStateMachineAlias response did not include an alias ARN",
      );
    }
    return {
      schemaVersion: 1,
      name: plan.name,
      region: plan.region,
      stateMachineArn: created.stateMachineArn,
      versionArn: created.versionArn,
      aliasArn: alias.aliasArn,
      definitionSha256: plan.definitionSha256,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    if (error instanceof StateMachineDeploymentError) throw error;
    throw new StateMachineDeploymentError(
      `State machine deployment failed: ${message(error)}`,
      { cause: error },
    );
  }
}

export async function executeStateMachine(
  aliasArn: string,
  input: unknown,
  clients: StateMachineClients,
): Promise<{
  readonly status: "SUCCEEDED";
  readonly output: unknown;
  readonly durationMs: number;
}> {
  const started = await clients.startExecution(
    aliasArn,
    JSON.stringify(input),
    `fusion-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  if (started.executionArn === undefined) {
    throw new StateMachineDeploymentError("StartExecution returned no execution ARN");
  }
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    const execution = await clients.describeExecution(started.executionArn);
    if (execution.status === "RUNNING") {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
      continue;
    }
    if (execution.status !== "SUCCEEDED") {
      throw new StateMachineDeploymentError(
        `State-machine execution failed (${execution.status ?? "UNKNOWN"}): ${execution.error ?? ""} ${execution.cause ?? ""}`.trim(),
      );
    }
    if (execution.output === undefined) {
      throw new StateMachineDeploymentError("Successful execution returned no output");
    }
    const start = execution.startDate ?? started.startDate;
    if (start === undefined || execution.stopDate === undefined) {
      throw new StateMachineDeploymentError("Execution timing metadata is incomplete");
    }
    return {
      status: "SUCCEEDED",
      output: JSON.parse(execution.output) as unknown,
      durationMs: execution.stopDate.getTime() - start.getTime(),
    };
  }
  throw new StateMachineDeploymentError("Timed out waiting for state-machine execution");
}

export async function cleanupStateMachineManifest(
  manifest: StateMachineManifest,
  approval: { readonly approveDelete: boolean; readonly expectedDefinitionSha256: string },
  clients?: StateMachineClients,
): Promise<void> {
  if (!approval.approveDelete) {
    throw new StateMachineDeploymentError("Cleanup requires explicit delete approval");
  }

  if (approval.expectedDefinitionSha256 !== manifest.definitionSha256) {
    throw new StateMachineDeploymentError("Cleanup definition hash does not match manifest");
  }
  const client = clients ?? createStateMachineClients(manifest.region);
  await client.deleteAlias(manifest.aliasArn);
  await client.deleteStateMachine(manifest.stateMachineArn);
}

export async function benchmarkStateMachineAliases(options: {
  readonly sampleCount: number;
  readonly input: unknown;
  readonly originalAliasArn: string;
  readonly optimizedAliasArn: string;
  readonly originalTransitionCount: number;
  readonly optimizedTransitionCount: number;
  readonly region: string;
  readonly pricePer1000TransitionsUsd?: number;
}, clients?: StateMachineClients): Promise<StateMachineBenchmarkResult> {
  if (!Number.isInteger(options.sampleCount)
    || options.sampleCount < 1
    || options.sampleCount > 20) {
    throw new StateMachineDeploymentError(
      "State-machine benchmark sample count must be from 1 through 20",
    );
  }
  const originalDurations: number[] = [];
  const optimizedDurations: number[] = [];
  const client = clients ?? createStateMachineClients(options.region);
  for (let index = 0; index < options.sampleCount; index += 1) {
    const original = await executeStateMachine(
      options.originalAliasArn,
      options.input,
      client,
    );
    const optimized = await executeStateMachine(
      options.optimizedAliasArn,
      options.input,
      client,
    );
    if (stableJson(original.output) !== stableJson(optimized.output)) {
      throw new StateMachineDeploymentError(
        `State-machine output mismatch on sample ${index + 1}`,
      );
    }
    originalDurations.push(original.durationMs);
    optimizedDurations.push(optimized.durationMs);
  }
  const originalDurationMs = summarize(originalDurations);
  const optimizedDurationMs = summarize(optimizedDurations);
  const medianSavingsMs = round(
    originalDurationMs.median - optimizedDurationMs.median,
  );
  const medianImprovementPercent = originalDurationMs.median === 0
    ? 0
    : round((medianSavingsMs / originalDurationMs.median) * 100);
  const price = options.pricePer1000TransitionsUsd ?? 0.025;
  const originalCost = round(options.originalTransitionCount * price, 6);
  const optimizedCost = round(options.optimizedTransitionCount * price, 6);

  return {
    sampleCount: options.sampleCount,
    outputsEquivalent: true,
    originalDurationMs,
    optimizedDurationMs,
    medianSavingsMs,
    medianImprovementPercent,
    estimatedTransitionsPerExecution: {
      original: options.originalTransitionCount,
      optimized: options.optimizedTransitionCount,
    },
    estimatedCostUsdPer1000Executions: {
      original: originalCost,
      optimized: optimizedCost,
      savings: round(originalCost - optimizedCost, 6),
    },
  };
}

function createStateMachineClients(region: string): StateMachineClients {
  const client = new SFNClient({ region });
  return {
    exists: async (name) => {
      let nextToken: string | undefined;
      do {
        const response = await client.send(new ListStateMachinesCommand({
          maxResults: 1000,
          ...(nextToken === undefined ? {} : { nextToken }),
        }));
        if (response.stateMachines?.some((machine) => machine.name === name)) {
          return true;
        }
        nextToken = response.nextToken;
      } while (nextToken !== undefined);
      return false;
    },
    getDefinition: async (stateMachineArn) => {
      const response = await client.send(new DescribeStateMachineCommand({
        stateMachineArn,
      }));
      return { name: response.name, definition: response.definition };
    },
    create: async (plan) => {
      const response = await client.send(new CreateStateMachineCommand({
        name: plan.name,
        definition: JSON.stringify(plan.definition),
        roleArn: plan.roleArn,
        type: "STANDARD",
        publish: true,
        versionDescription: `Definition SHA-256: ${plan.definitionSha256}`,
        tags: [
          { key: "CreatedBy", value: "aws-lambda-fusion-optimizer" },
          { key: "DefinitionSha256", value: plan.definitionSha256 },
        ],
      }));
      return {
        stateMachineArn: response.stateMachineArn,
        versionArn: response.stateMachineVersionArn,
      };
    },
    createAlias: async (aliasName, versionArn) => {
      const response = await client.send(new CreateStateMachineAliasCommand({
        name: aliasName,
        routingConfiguration: [{
          stateMachineVersionArn: versionArn,
          weight: 100,
        }],
      }));
      return { aliasArn: response.stateMachineAliasArn };
    },
    startExecution: async (aliasArn, input, name) => {
      const response = await client.send(new StartExecutionCommand({
        stateMachineArn: aliasArn,
        input,
        name,
      }));
      return { executionArn: response.executionArn, startDate: response.startDate };
    },
    describeExecution: async (executionArn) => {
      const response = await client.send(new DescribeExecutionCommand({ executionArn }));
      return {
        status: response.status,
        output: response.output,
        error: response.error,
        cause: response.cause,
        startDate: response.startDate,
        stopDate: response.stopDate,
      };
    },
    deleteAlias: async (aliasArn) => {
      await client.send(new DeleteStateMachineAliasCommand({ stateMachineAliasArn: aliasArn }));
    },
    deleteStateMachine: async (stateMachineArn) => {
      await client.send(new DeleteStateMachineCommand({ stateMachineArn }));
    },
  };
}

function sanitizeName(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9-_]/g, "-").replace(/-+/g, "-");
  return sanitized.slice(0, 80);
}

function summarize(values: readonly number[]): StateMachineMetricSummary {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!;
  return {
    min: sorted[0]!,
    median: round(median),
    max: sorted.at(-1)!,
    average: round(
      sorted.reduce((total, value) => total + value, 0) / sorted.length,
    ),
  };
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(record[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
