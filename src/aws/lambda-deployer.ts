import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

import type { GeneratedHandler } from "../generator/code-generator";
import type { DeploymentSettings } from "../parser/workflow-parser";

export interface LambdaDeploymentPlan {
  readonly action: "create";
  readonly functionName: string;
  readonly region: string;
  readonly runtime: "nodejs20.x" | "nodejs22.x";
  readonly architecture: "arm64" | "x86_64";
  readonly roleArn: string;
  readonly handler: "index.handler";
  readonly timeoutSeconds: number;
  readonly memoryMb: number;
  readonly zipFile: string;
  readonly zipSizeBytes: number;
  readonly zipSha256: string;
}

export class DeploymentPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeploymentPlanError";
  }
}

export async function createLambdaDeploymentPlans(
  artifacts: readonly GeneratedHandler[],
  settings: DeploymentSettings | undefined,
): Promise<LambdaDeploymentPlan[]> {
  if (settings === undefined) {
    throw new DeploymentPlanError(
      "Workflow deployment settings are required to create a deployment plan",
    );
  }

  return Promise.all(artifacts.map(async (artifact) => {
    if (artifact.zipFile === undefined) {
      throw new DeploymentPlanError(
        `Artifact "${artifact.functionName}" does not have a deployment ZIP`,
      );
    }

    const [zipContents, zipStats] = await Promise.all([
      readFile(artifact.zipFile),
      stat(artifact.zipFile),
    ]);

    return {
      action: "create" as const,
      functionName: artifact.functionName,
      region: settings.region,
      runtime: settings.runtime,
      architecture: settings.architecture,
      roleArn: settings.roleArn,
      handler: "index.handler" as const,
      timeoutSeconds: settings.timeoutSeconds,
      memoryMb: settings.memoryMb,
      zipFile: artifact.zipFile,
      zipSizeBytes: zipStats.size,
      zipSha256: createHash("sha256").update(zipContents).digest("hex"),
    };
  }));
}
