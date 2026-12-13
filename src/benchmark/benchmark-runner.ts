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
