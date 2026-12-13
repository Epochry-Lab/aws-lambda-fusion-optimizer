import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { zipSync, type Zippable } from "fflate";

import type { FusionGroup } from "../optimizer/fusion-engine";
import type { Workflow } from "../parser/workflow-parser";

export interface GeneratedHandler {
  readonly functionName: string;
  readonly handlerFile: string;
  readonly handlerExport: "handler";
  readonly manifestFile: string;
  readonly zipFile?: string;
}

export interface GenerationOptions {
  readonly zip?: boolean;
}

export interface OriginalGenerationOptions extends GenerationOptions {
  readonly nameSuffix?: string;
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
  options: GenerationOptions = {},
): Promise<GeneratedHandler[]> {
  const resolvedSourceRoot = resolve(sourceRoot);
  const preparedGroups = await Promise.all(groups.map(async (group) => ({
    group,
    handlers: await Promise.all(group.steps.map(async (step) => {
      if (step.source === undefined) {
        throw new CodeGenerationError(
          `Step "${step.id}" is missing source handler metadata`,
        );
      }

      const modulePath = resolveSourceModule(
        resolvedSourceRoot,
        step.source.module,
      );
      const bundle = await bundleSourceModule(step.id, modulePath);
      validateHandlerExport(
        step.id,
        modulePath,
        step.source.export,
        bundle,
      );

      return {
        modulePath,
        sourceRelativePath: relative(resolvedSourceRoot, modulePath),
        exportName: step.source.export,
        stepId: step.id,
        bundle,
      };
    })),
  })));

  const artifacts: GeneratedHandler[] = [];
  for (const prepared of preparedGroups) {
    const artifactDirectory = resolve(
      outputDirectory,
      prepared.group.proposedFunctionName,
    );
    const zipFile = `${artifactDirectory}.zip`;
    await rm(artifactDirectory, { recursive: true, force: true });
    await rm(zipFile, { force: true });
    const handlerFile = resolve(
      artifactDirectory,
      "index.js",
    );
    const packagedHandlers = prepared.handlers.map((handler) => ({
      ...handler,
      packagedModulePath: resolve(
        artifactDirectory,
        "source",
        handler.sourceRelativePath,
      ),
    }));

    for (const handler of packagedHandlers) {
      await mkdir(dirname(handler.packagedModulePath), { recursive: true });
      await writeFile(handler.packagedModulePath, handler.bundle);
    }

    await writeFile(
      handlerFile,
      renderMediator(handlerFile, packagedHandlers),
      "utf8",
    );
    const manifestFile = resolve(artifactDirectory, "fusion-manifest.json");
    await writeFile(
      manifestFile,
      JSON.stringify({
        functionName: prepared.group.proposedFunctionName,
        handler: "index.handler",
        handoff: "output-to-event",
        sources: packagedHandlers.map((handler) => ({
          stepId: handler.stepId,
          module: `source/${toPosixPath(handler.sourceRelativePath)}`,
          export: handler.exportName,
        })),
      }, null, 2),
      "utf8",
    );
    const artifact: GeneratedHandler = {
      functionName: prepared.group.proposedFunctionName,
      handlerFile,
      handlerExport: "handler",
      manifestFile,
    };
    if (options.zip === true) {
      await writeFile(zipFile, await createArtifactZip(artifactDirectory));
      artifacts.push({ ...artifact, zipFile });
    } else {
      artifacts.push(artifact);
    }
  }

  return artifacts;
}

export async function generateOriginalHandlers(
  workflow: Workflow,
  sourceRoot: string,
  outputDirectory: string,
  options: OriginalGenerationOptions = {},
): Promise<GeneratedHandler[]> {
  const resolvedSourceRoot = resolve(sourceRoot);
  const prepared = await Promise.all(workflow.steps.map(async (step) => {
    if (step.source === undefined) {
      throw new CodeGenerationError(
        `Step "${step.id}" is missing source handler metadata`,
      );
    }
    const modulePath = resolveSourceModule(
      resolvedSourceRoot,
      step.source.module,
    );
    const bundle = await bundleSourceModule(step.id, modulePath);
    validateHandlerExport(
      step.id,
      modulePath,
      step.source.export,
      bundle,
    );
    return {
      functionName: createOriginalFunctionName(
        workflow.name,
        step.id,
        options.nameSuffix,
      ),
      stepId: step.id,
      exportName: step.source.export,
      bundle,
    };
  }));

  const artifacts: GeneratedHandler[] = [];
  for (const handler of prepared) {
    const artifactDirectory = resolve(outputDirectory, handler.functionName);
    const handlerFile = resolve(artifactDirectory, "index.js");
    const sourceFile = resolve(artifactDirectory, "source", "index.js");
    const manifestFile = resolve(artifactDirectory, "original-manifest.json");
    const zipFile = `${artifactDirectory}.zip`;
    await rm(artifactDirectory, { recursive: true, force: true });
    await rm(zipFile, { force: true });
    await mkdir(dirname(sourceFile), { recursive: true });
    await writeFile(sourceFile, handler.bundle);
    await writeFile(
      handlerFile,
      [
        '"use strict";',
        "",
        `const sourceHandler = require("./source/index.js")[${JSON.stringify(handler.exportName)}];`,
        "",
        "exports.handler = async (event, context) => sourceHandler(event, context);",
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      manifestFile,
      JSON.stringify({
        functionName: handler.functionName,
        handler: "index.handler",
        stepId: handler.stepId,
        sourceExport: handler.exportName,
        sourceType: "original",
      }, null, 2),
      "utf8",
    );
    const artifact: GeneratedHandler = {
      functionName: handler.functionName,
      handlerFile,
      handlerExport: "handler",
      manifestFile,
    };
    if (options.zip === true) {
      await writeFile(zipFile, await createArtifactZip(artifactDirectory));
      artifacts.push({ ...artifact, zipFile });
    } else {
      artifacts.push(artifact);
    }
  }
  return artifacts;
}

export function createOriginalFunctionName(
  workflowName: string,
  stepId: string,
  suffix?: string,
): string {
  return `${workflowName}-${stepId}-original${suffix === undefined || suffix === "" ? "" : `-${suffix}`}`
    .replace(/[^A-Za-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

async function createArtifactZip(
  artifactDirectory: string,
): Promise<Uint8Array> {
  const entries = await collectZipEntries(artifactDirectory);
  return zipSync(entries, { level: 9 });
}

async function collectZipEntries(
  directory: string,
  relativeDirectory = "",
): Promise<Zippable> {
  const entries: Zippable = {};
  const directoryEntries = await readdir(directory, { withFileTypes: true });
  directoryEntries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of directoryEntries) {
    const absolutePath = resolve(directory, entry.name);
    const relativePath = relativeDirectory === ""
      ? entry.name
      : `${relativeDirectory}/${entry.name}`;

    if (entry.isDirectory()) {
      Object.assign(
        entries,
        await collectZipEntries(absolutePath, relativePath),
      );
    } else if (entry.isFile()) {
      entries[relativePath] = [
        new Uint8Array(await readFile(absolutePath)),
        { mtime: new Date(1980, 0, 1, 0, 0, 0) },
      ];
    }
  }

  return entries;
}

async function bundleSourceModule(
  stepId: string,
  modulePath: string,
): Promise<Uint8Array> {
  try {
    const result = await build({
      entryPoints: [modulePath],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node20",
      external: ["@aws-sdk/*"],
      nodePaths: [resolve(process.cwd(), "node_modules")],
      write: false,
      logLevel: "silent",
    });
    const output = result.outputFiles[0];
    if (output === undefined) {
      throw new Error("esbuild produced no output");
    }
    return output.contents;
  } catch (error) {
    throw new CodeGenerationError(
      `Cannot bundle source module for step "${stepId}": ${modulePath}`,
      { cause: error },
    );
  }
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
  bundle: Uint8Array,
): void {
  const sourceModule = { exports: {} as Record<string, unknown> };
  const localRequire = createRequire(modulePath);

  try {
    const executeBundle = new Function(
      "exports",
      "require",
      "module",
      "__filename",
      "__dirname",
      Buffer.from(bundle).toString("utf8"),
    );
    executeBundle(
      sourceModule.exports,
      (specifier: string) => specifier.startsWith("@aws-sdk/")
        ? createExternalModuleStub()
        : localRequire(specifier),
      sourceModule,
      modulePath,
      dirname(modulePath),
    );
  } catch (error) {
    throw new CodeGenerationError(
      `Cannot evaluate bundled source for step "${stepId}": ${modulePath}`,
      { cause: error },
    );
  }

  if (
    !(exportName in sourceModule.exports)
    || typeof sourceModule.exports[exportName] !== "function"
  ) {
    throw new CodeGenerationError(
      `Source export "${exportName}" for step "${stepId}" is not a function`,
    );
  }
}

function createExternalModuleStub(): unknown {
  const target = function () {};
  let stub: typeof target;
  stub = new Proxy(target, {
    apply: () => stub,
    construct: () => stub,
    get: () => stub,
  });
  return stub;
}

function renderMediator(
  handlerFile: string,
  handlers: readonly { packagedModulePath: string; exportName: string }[],
): string {
  const imports = handlers.map((handler, index) => {
    const importPath = toRequirePath(relative(
      dirname(handlerFile),
      handler.packagedModulePath,
    ));
    return `const handler${index} = require(${JSON.stringify(importPath)})[${JSON.stringify(handler.exportName)}];`;
  });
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

function toRequirePath(path: string): string {
  const posixPath = toPosixPath(path);
  return posixPath.startsWith(".") ? posixPath : `./${posixPath}`;
}

function toPosixPath(path: string): string {
  return path.split(sep).join("/");
}
