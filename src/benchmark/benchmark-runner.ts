import { isDeepStrictEqual } from "node:util";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { FusionGroup } from "../optimizer/fusion-engine";

export interface OutputComparisonResult {
  readonly equivalent: true;
  readonly functionName: string;
  readonly originalOutput: unknown;
  readonly fusedOutput: unknown;
}

export class OutputComparisonError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OutputComparisonError";
  }
}

export interface LambdaReportSample {
    readonly durationMs: number;
    readonly billedDurationMs: number;
    readonly memorySizeMb: number;
    readonly maxMemoryUsedMb: number;
    readonly initDurationMs?: number;
  }

export interface ObservedBenchmarkResult {
    readonly sampleCount: number;
    readonly samplesWithInitDuration: number;
    readonly durationMs: MetricSummary;
    readonly billedDurationMs: MetricSummary;
    readonly initDurationMs: MetricSummary | null;
    readonly estimatedFusedResponseMs: number;
    readonly medianMinusEstimateMs: number;
    readonly classification: "observed-not-controlled-cold-warm";
  }

export interface MetricSummary {
    readonly min: number;
    readonly median: number;
    readonly max: number;
    readonly average: number;
  }

export class BenchmarkError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "BenchmarkError";
    }
  }

export async function benchmarkObservedInvocations(
    sampleCount: number,
    estimatedFusedResponseMs: number,
    invoke: () => Promise<{ logs: string }>,
  ): Promise<ObservedBenchmarkResult> {
    if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > 100) {
      throw new BenchmarkError("Sample count must be an integer from 1 through 100");
    }

    const samples: LambdaReportSample[] = [];
    for (let index = 0; index < sampleCount; index += 1) {
      const result = await invoke();
      samples.push(parseLambdaReport(result.logs));
    }
    const initDurations = samples.flatMap((sample) =>
      sample.initDurationMs === undefined ? [] : [sample.initDurationMs],
    );
    const durationSummary = summarize(samples.map((sample) => sample.durationMs));

    return {
      sampleCount: samples.length,
      samplesWithInitDuration: initDurations.length,
      durationMs: durationSummary,
      billedDurationMs: summarize(
        samples.map((sample) => sample.billedDurationMs),
      ),
      initDurationMs: initDurations.length === 0
        ? null
        : summarize(initDurations),
      estimatedFusedResponseMs,
      medianMinusEstimateMs:
        round(durationSummary.median - estimatedFusedResponseMs),
      classification: "observed-not-controlled-cold-warm",
    };
  }

export function parseLambdaReport(logs: string): LambdaReportSample {
    const reportLine = logs.split(/\r?\n/).find((line) => line.startsWith("REPORT "));
    if (reportLine === undefined) {
      throw new BenchmarkError("Lambda logs did not contain a REPORT line");
    }

    const durationMs = readReportNumber(reportLine, /Duration: ([\d.]+) ms/);
    const billedDurationMs = readReportNumber(
      reportLine,
      /Billed Duration: ([\d.]+) ms/,
    );
    const memorySizeMb = readReportNumber(reportLine, /Memory Size: ([\d.]+) MB/);
    const maxMemoryUsedMb = readReportNumber(
      reportLine,
      /Max Memory Used: ([\d.]+) MB/,
    );
    const initMatch = reportLine.match(/Init Duration: ([\d.]+) ms/);
    const initDurationMs = initMatch?.[1] === undefined
      ? undefined
      : Number(initMatch[1]);

    return {
      durationMs,
      billedDurationMs,
      memorySizeMb,
      maxMemoryUsedMb,
      ...(initDurationMs === undefined ? {} : { initDurationMs }),
    };
}

export async function compareFusionGroupOutput(
  group: FusionGroup,
  sourceRoot: string,
  event: unknown,
  invokeFused: (event: unknown) => Promise<unknown>,
): Promise<OutputComparisonResult> {
  const originalOutput = normalizeJson(await runOriginalChain(
    group,
    sourceRoot,
    event,
  ));
  const fusedOutput = normalizeJson(await invokeFused(event));

  if (!isDeepStrictEqual(originalOutput, fusedOutput)) {
    const difference = findFirstDifference(originalOutput, fusedOutput);
    throw new OutputComparisonError(
      `Output mismatch at ${difference.path}: original=${formatValue(difference.original)}, fused=${formatValue(difference.fused)}`,
    );
  }

  return {
    equivalent: true,
    functionName: group.proposedFunctionName,
    originalOutput,
    fusedOutput,
  };
}

async function runOriginalChain(
  group: FusionGroup,
  sourceRoot: string,
  event: unknown,
): Promise<unknown> {
  const resolvedSourceRoot = resolve(sourceRoot);
  let currentEvent = event;
  const context = { awsRequestId: "local-output-comparison" };

  for (const step of group.steps) {
    if (step.source === undefined) {
      throw new OutputComparisonError(
        `Step "${step.id}" is missing source handler metadata`,
      );
    }
    const modulePath = resolveSourceModule(
      resolvedSourceRoot,
      step.source.module,
    );
    let sourceModule: unknown;
    try {
      sourceModule = require(modulePath) as unknown;
    } catch (error) {
      throw new OutputComparisonError(
        `Cannot load original source module for step "${step.id}": ${modulePath}`,
        { cause: error },
      );
    }
    if (
      typeof sourceModule !== "object"
      || sourceModule === null
      || typeof (sourceModule as Record<string, unknown>)[step.source.export]
        !== "function"
    ) {
      throw new OutputComparisonError(
        `Original source export "${step.source.export}" for step "${step.id}" is not a function`,
      );
    }
    const handler = (sourceModule as Record<string, unknown>)[
      step.source.export
    ] as (event: unknown, context: object) => unknown;
    currentEvent = await handler(currentEvent, context);
  }

  return currentEvent;
}

function resolveSourceModule(sourceRoot: string, modulePath: string): string {
  if (isAbsolute(modulePath)) {
    throw new OutputComparisonError(
      `Source module must be relative to the source root: "${modulePath}"`,
    );
  }
  const resolvedModule = resolve(sourceRoot, modulePath);
  const relativePath = relative(sourceRoot, resolvedModule);
  if (
    relativePath === ".."
    || relativePath.startsWith(`..${sep}`)
    || isAbsolute(relativePath)
  ) {
    throw new OutputComparisonError(
      `Source module escapes the source root: "${modulePath}"`,
    );
  }
  return resolvedModule;
}

function normalizeJson(value: unknown): unknown {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : JSON.parse(serialized) as unknown;
  } catch (error) {
    throw new OutputComparisonError(
      "Output cannot be represented as JSON",
      { cause: error },
    );
  }
}

function findFirstDifference(
  original: unknown,
  fused: unknown,
  path = "$",
): { path: string; original: unknown; fused: unknown } {
  if (isDeepStrictEqual(original, fused)) {
    return { path, original, fused };
  }
  if (Array.isArray(original) && Array.isArray(fused)) {
    const length = Math.max(original.length, fused.length);
    for (let index = 0; index < length; index += 1) {
      if (!isDeepStrictEqual(original[index], fused[index])) {
        return findFirstDifference(
          original[index],
          fused[index],
          `${path}[${index}]`,
        );
      }
    }
  }
  if (isRecord(original) && isRecord(fused)) {
    const keys = [...new Set([
      ...Object.keys(original),
      ...Object.keys(fused),
    ])].sort();
    for (const key of keys) {
      if (!isDeepStrictEqual(original[key], fused[key])) {
        return findFirstDifference(
          original[key],
          fused[key],
          `${path}.${key}`,
        );
      }
    }
  }
  return { path, original, fused };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function readReportNumber(line: string, pattern: RegExp): number {
  const value = line.match(pattern)?.[1];
  if (value === undefined) {
    throw new BenchmarkError(`Lambda REPORT line is missing ${pattern.source}`);
  }
  return Number(value);
}

function summarize(values: readonly number[]): MetricSummary {
  if (values.length === 0) {
    throw new BenchmarkError("Cannot summarize an empty metric set");
  }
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

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
