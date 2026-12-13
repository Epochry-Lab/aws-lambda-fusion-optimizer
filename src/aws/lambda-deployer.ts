import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
  IAMClient,
  GetRoleCommand,
} from "@aws-sdk/client-iam";
import {
  CreateFunctionCommand,
  GetFunctionCommand,
  LambdaClient,
  ResourceNotFoundException,
  waitUntilFunctionActiveV2,
} from "@aws-sdk/client-lambda";
import {
  GetCallerIdentityCommand,
  STSClient,
} from "@aws-sdk/client-sts";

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

export interface AwsPreflightClients {
  readonly getCallerIdentity: () => Promise<{
    account: string | undefined;
    arn: string | undefined;
    userId: string | undefined;
  }>;
  readonly getRole: (
    roleName: string,
  ) => Promise<{ arn: string | undefined }>;
  readonly functionExists: (functionName: string) => Promise<boolean>;
}

export interface AwsPreflightResult {
  readonly contactsAws: true;
  readonly readOnly: true;
  readonly callerIdentity: {
    readonly account: string;
    readonly arn: string;
    readonly userId: string;
  };
  readonly roleArn: string;
  readonly availableFunctionNames: readonly string[];
}

export class AwsPreflightError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AwsPreflightError";
  }
}

export interface LambdaCreateClient {
  readonly createFunction: (
    plan: LambdaDeploymentPlan,
    zipContents: Uint8Array,
  ) => Promise<{
    functionArn: string | undefined;
    version: string | undefined;
  }>;
  readonly waitUntilActive: (functionName: string) => Promise<void>;
}

export interface LambdaDeploymentResult {
  readonly action: "created";
  readonly functionName: string;
  readonly functionArn: string;
  readonly version: string;
  readonly state: "Active";
  readonly zipSha256: string;
}

export class LambdaDeploymentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LambdaDeploymentError";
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

export async function preflightLambdaDeployment(
  plans: readonly LambdaDeploymentPlan[],
  clients?: AwsPreflightClients,
): Promise<AwsPreflightResult> {
  if (plans.length === 0) {
    throw new AwsPreflightError("At least one deployment plan is required");
  }

  const firstPlan = plans[0]!;
  if (plans.some((plan) => plan.region !== firstPlan.region)) {
    throw new AwsPreflightError(
      "All deployment plans must use the same AWS region",
    );
  }
  if (plans.some((plan) => plan.roleArn !== firstPlan.roleArn)) {
    throw new AwsPreflightError(
      "All deployment plans must use the same Lambda execution role",
    );
  }

  const awsClients = clients ?? createAwsPreflightClients(firstPlan.region);
  try {
    const [identity, role] = await Promise.all([
      awsClients.getCallerIdentity(),
      awsClients.getRole(extractRoleName(firstPlan.roleArn)),
    ]);

    if (
      identity.account === undefined
      || identity.arn === undefined
      || identity.userId === undefined
    ) {
      throw new AwsPreflightError(
        "AWS caller identity response was missing required fields",
      );
    }
    if (role.arn !== firstPlan.roleArn) {
      throw new AwsPreflightError(
        `IAM role ARN mismatch: expected "${firstPlan.roleArn}"`,
      );
    }

    const nameChecks = await Promise.all(plans.map(async (plan) => ({
      functionName: plan.functionName,
      exists: await awsClients.functionExists(plan.functionName),
    })));
    const conflict = nameChecks.find((check) => check.exists);
    if (conflict !== undefined) {
      throw new AwsPreflightError(
        `Lambda function already exists: "${conflict.functionName}"`,
      );
    }

    return {
      contactsAws: true,
      readOnly: true,
      callerIdentity: {
        account: identity.account,
        arn: identity.arn,
        userId: identity.userId,
      },
      roleArn: firstPlan.roleArn,
      availableFunctionNames: nameChecks.map((check) => check.functionName),
    };
  } catch (error) {
    if (error instanceof AwsPreflightError) {
      throw error;
    }
    throw new AwsPreflightError(
      `AWS preflight failed: ${getErrorMessage(error)}`,
      { cause: error },
    );
  }
}

export async function deployNewLambdaFunction(
  plan: LambdaDeploymentPlan,
  options: {
    readonly approveCreate: boolean;
    readonly expectedZipSha256: string;
  },
  dependencies: {
    readonly preflight?: (
      plans: readonly LambdaDeploymentPlan[],
    ) => Promise<AwsPreflightResult>;
    readonly client?: LambdaCreateClient;
  } = {},
): Promise<LambdaDeploymentResult> {
  if (!options.approveCreate) {
    throw new LambdaDeploymentError(
      "Creating a Lambda requires explicit --approve-create confirmation",
    );
  }
  if (!/^[a-fA-F0-9]{64}$/.test(options.expectedZipSha256)) {
    throw new LambdaDeploymentError(
      "Expected ZIP SHA-256 must contain exactly 64 hexadecimal characters",
    );
  }

  const zipContents = await readFile(plan.zipFile);
  const actualZipSha256 = createHash("sha256")
    .update(zipContents)
    .digest("hex");
  if (actualZipSha256 !== plan.zipSha256) {
    throw new LambdaDeploymentError(
      `Deployment ZIP changed after planning: expected "${plan.zipSha256}", got "${actualZipSha256}"`,
    );
  }
  if (actualZipSha256 !== options.expectedZipSha256.toLowerCase()) {
    throw new LambdaDeploymentError(
      `Approved ZIP SHA-256 does not match "${plan.functionName}"`,
    );
  }

  const runPreflight = dependencies.preflight ?? preflightLambdaDeployment;
  await runPreflight([plan]);

  const client = dependencies.client ?? createLambdaCreateClient(plan.region);
  try {
    const created = await client.createFunction(plan, zipContents);
    await client.waitUntilActive(plan.functionName);
    if (created.functionArn === undefined || created.version === undefined) {
      throw new LambdaDeploymentError(
        "CreateFunction response was missing the function ARN or version",
      );
    }

    return {
      action: "created",
      functionName: plan.functionName,
      functionArn: created.functionArn,
      version: created.version,
      state: "Active",
      zipSha256: actualZipSha256,
    };
  } catch (error) {
    if (error instanceof LambdaDeploymentError) {
      throw error;
    }
    throw new LambdaDeploymentError(
      `Lambda creation failed: ${getErrorMessage(error)}`,
      { cause: error },
    );
  }
}

function createAwsPreflightClients(region: string): AwsPreflightClients {
  const sts = new STSClient({ region });
  const iam = new IAMClient({ region });
  const lambda = new LambdaClient({ region });

  return {
    getCallerIdentity: async () => {
      const response = await sts.send(new GetCallerIdentityCommand({}));
      return {
        account: response.Account,
        arn: response.Arn,
        userId: response.UserId,
      };
    },
    getRole: async (roleName) => {
      const response = await iam.send(new GetRoleCommand({ RoleName: roleName }));
      return { arn: response.Role?.Arn };
    },
    functionExists: async (functionName) => {
      try {
        await lambda.send(new GetFunctionCommand({ FunctionName: functionName }));
        return true;
      } catch (error) {
        if (error instanceof ResourceNotFoundException) {
          return false;
        }
        throw error;
      }
    },
  };
}

function createLambdaCreateClient(region: string): LambdaCreateClient {
  const lambda = new LambdaClient({ region });

  return {
    createFunction: async (plan, zipContents) => {
      const response = await lambda.send(new CreateFunctionCommand({
        FunctionName: plan.functionName,
        Runtime: plan.runtime,
        Role: plan.roleArn,
        Handler: plan.handler,
        Code: { ZipFile: zipContents },
        Timeout: plan.timeoutSeconds,
        MemorySize: plan.memoryMb,
        Architectures: [plan.architecture],
        Publish: true,
      }));
      return {
        functionArn: response.FunctionArn,
        version: response.Version,
      };
    },
    waitUntilActive: async (functionName) => {
      await waitUntilFunctionActiveV2(
        { client: lambda, maxWaitTime: 300 },
        { FunctionName: functionName },
      );
    },
  };
}

function extractRoleName(roleArn: string): string {
  const rolePath = roleArn.split(":role/")[1];
  if (rolePath === undefined || rolePath === "") {
    throw new AwsPreflightError(`Invalid Lambda execution role ARN: "${roleArn}"`);
  }
  return rolePath.split("/").at(-1)!;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
