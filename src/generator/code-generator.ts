import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { FusionGroup } from "../optimizer/fusion-engine";

export interface GeneratedHandler {
  readonly functionName: string;
  readonly handlerFile: string;
  readonly handlerExport: "handler";
}

export class CodeGenerationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CodeGenerationError";
  }
}

export async function generateFusionHandlers(
  groups: readonly FusionGroup[],
  sourceRoot: string,
  outputDirectory: string,
): Promise<GeneratedHandler[]> {
  const resolvedSourceRoot = resolve(sourceRoot);
  const preparedGroups = groups.map((group) => ({
    group,
    handlers: group.steps.map((step) => {
      if (step.source === undefined) {
        throw new CodeGenerationError(
          `Step "${step.id}" is missing source handler metadata`,
        );
      }

      const modulePath = resolveSourceModule(
        resolvedSourceRoot,
        step.source.module,
      );
      validateHandlerExport(step.id, modulePath, step.source.export);

      return {
        modulePath,
        exportName: step.source.export,
      };
    }),
  }));

  const artifacts: GeneratedHandler[] = [];
  for (const prepared of preparedGroups) {
    const handlerFile = resolve(
      outputDirectory,
      prepared.group.proposedFunctionName,
      "index.js",
    );
    await mkdir(dirname(handlerFile), { recursive: true });
    await writeFile(
      handlerFile,
      renderMediator(prepared.handlers),
      "utf8",
    );
    artifacts.push({
      functionName: prepared.group.proposedFunctionName,
      handlerFile,
      handlerExport: "handler",
    });
  }

  return artifacts;
}

function resolveSourceModule(sourceRoot: string, modulePath: string): string {
  if (isAbsolute(modulePath)) {
    throw new CodeGenerationError(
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
    throw new CodeGenerationError(
      `Source module escapes the source root: "${modulePath}"`,
    );
  }

  return resolvedModule;
}

function validateHandlerExport(
  stepId: string,
  modulePath: string,
  exportName: string,
): void {
  let sourceModule: unknown;

  try {
    sourceModule = require(modulePath) as unknown;
  } catch (error) {
    throw new CodeGenerationError(
      `Cannot load source module for step "${stepId}": ${modulePath}`,
      { cause: error },
    );
  }

  if (
    typeof sourceModule !== "object"
    || sourceModule === null
    || !(exportName in sourceModule)
    || typeof (sourceModule as Record<string, unknown>)[exportName]
      !== "function"
  ) {
    throw new CodeGenerationError(
      `Source export "${exportName}" for step "${stepId}" is not a function`,
    );
  }
}

function renderMediator(
  handlers: readonly { modulePath: string; exportName: string }[],
): string {
  const imports = handlers.map((handler, index) =>
    `const handler${index} = require(${JSON.stringify(handler.modulePath)})[${JSON.stringify(handler.exportName)}];`,
  );
  const calls = handlers.map((_, index) =>
    `  currentEvent = await handler${index}(currentEvent, context);`,
  );

  return [
    '"use strict";',
    "",
    ...imports,
    "",
    "exports.handler = async (event, context) => {",
    "  let currentEvent = event;",
    ...calls,
    "  return currentEvent;",
    "};",
    "",
  ].join("\n");
}
