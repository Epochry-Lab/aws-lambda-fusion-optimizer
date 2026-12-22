import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AwsPreflightError,
  cleanupLambdaManifest,
  createLambdaDeploymentPlans,
  DeploymentPlanError,
  deployNewLambdaFunction,
  invokeDeployedLambda,
  LambdaDeploymentError,
  LambdaInvocationError,
  preflightLambdaDeployment,
  type AwsPreflightClients,
  type LambdaDeploymentPlan,
  type LambdaCreateClient,
  type LambdaInvokeClient,
  type LambdaCleanupClient,
} from "../src/aws/lambda-deployer";
import { generateFusionHandlers } from "../src/generator/code-generator";
import { WorkflowGraph } from "../src/graph/workflow-graph";
import { findFusionGroups } from "../src/optimizer/fusion-engine";
import { parseWorkflowFile } from "../src/parser/workflow-parser";

describe("createLambdaDeploymentPlans", () => {
  let outputDirectory: string;

  beforeEach(async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), "fusion-deployment-"));
  });

  describe("preflightLambdaDeployment", () => {
    const plan: LambdaDeploymentPlan = {
      action: "create",
      functionName: "checkout-fused",
      region: "us-east-1",
      runtime: "nodejs22.x",
      architecture: "arm64",
      roleArn: "arn:aws:iam::123456789012:role/lambda-fusion",
      handler: "index.handler",
      timeoutSeconds: 30,
      memoryMb: 128,
      zipFile: "checkout-fused.zip",
      zipSizeBytes: 100,
      zipSha256: "a".repeat(64),
    };

    function createClients(
      overrides: Partial<AwsPreflightClients> = {},
    ): AwsPreflightClients {
      return {
        getCallerIdentity: async () => ({
          account: "123456789012",
          arn: "arn:aws:iam::123456789012:user/tester",
          userId: "AIDATEST",
        }),
        getRole: async () => ({ arn: plan.roleArn }),
        functionExists: async () => false,
        ...overrides,
      };
    }

    it("verifies identity, role, and create-only name availability", async () => {
      await expect(preflightLambdaDeployment([plan], createClients()))
        .resolves.toEqual({
          contactsAws: true,
          readOnly: true,
          callerIdentity: {
            account: "123456789012",
            arn: "arn:aws:iam::123456789012:user/tester",
            userId: "AIDATEST",
          },
          roleArn: plan.roleArn,
          availableFunctionNames: ["checkout-fused"],
        });
    });

    it("fails strictly when a Lambda function name already exists", async () => {
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({ functionExists: async () => true }),
      )).rejects.toThrow('Lambda function already exists: "checkout-fused"');
    });

    it("wraps AWS credential and permission failures", async () => {
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({
          getCallerIdentity: async () => {
            throw new Error("credential provider failed");
          },
        }),
      )).rejects.toThrow("AWS preflight failed: credential provider failed");
      await expect(preflightLambdaDeployment(
        [plan],
        createClients({
          getCallerIdentity: async () => {
            throw new Error("credential provider failed");
          },
        }),
      )).rejects.toBeInstanceOf(AwsPreflightError);
    });
  });

  afterEach(async () => {
    await rm(outputDirectory, { recursive: true, force: true });
  });

  it("creates a create-only plan with ZIP integrity metadata", async () => {
    const examplesDirectory = join(__dirname, "..", "examples");
    const workflow = await parseWorkflowFile(join(
      examplesDirectory,
      "sequential.yaml",
    ));
    const artifacts = await generateFusionHandlers(
      findFusionGroups(new WorkflowGraph(workflow)),
      examplesDirectory,
      outputDirectory,
      { zip: true },
    );

    const [plan] = await createLambdaDeploymentPlans(
      artifacts,
      workflow.deployment,
    );

    expect(plan).toMatchObject({
      action: "create",
      functionName: "sequential-validate-receipt-fused",
      region: "us-east-1",
      runtime: "nodejs22.x",
      architecture: "arm64",
      roleArn: "arn:aws:iam::123456789012:role/lambda-fusion-example",
      handler: "index.handler",
      timeoutSeconds: 30,
      memoryMb: 128,
    });
    expect(plan?.zipSizeBytes).toBeGreaterThan(0);
    expect(plan?.zipSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("requires deployment settings", async () => {
    await expect(createLambdaDeploymentPlans([], undefined))
      .rejects.toThrow(DeploymentPlanError);
  });

  describe("deployNewLambdaFunction", () => {
    async function createPlan(): Promise<LambdaDeploymentPlan> {
      const zipFile = join(outputDirectory, "function.zip");
      const contents = Buffer.from("approved deployment ZIP");
      await writeFile(zipFile, contents);
      const zipStats = await readFile(zipFile);
      return {
        action: "create",
        functionName: "checkout-fused",
        region: "us-east-1",
        runtime: "nodejs22.x",
        architecture: "arm64",
        roleArn: "arn:aws:iam::123456789012:role/lambda-fusion",
        handler: "index.handler",
        timeoutSeconds: 30,
        memoryMb: 128,
        zipFile,
        zipSizeBytes: zipStats.byteLength,
        zipSha256: createHash("sha256").update(zipStats).digest("hex"),
      };
    }

    it("requires explicit approval before preflight or creation", async () => {
      const plan = await createPlan();
      const preflight = jest.fn();
      const createFunction = jest.fn();

      await expect(deployNewLambdaFunction(
        plan,
        { approveCreate: false, expectedZipSha256: plan.zipSha256 },
        {
          preflight,
          client: { createFunction, waitUntilActive: jest.fn() },
        },
      )).rejects.toThrow("explicit --approve-create");
      expect(preflight).not.toHaveBeenCalled();
      expect(createFunction).not.toHaveBeenCalled();
    });

    it("rejects a changed or unapproved ZIP before AWS writes", async () => {
      const plan = await createPlan();
      const createFunction = jest.fn();
      const dependencies = {
        preflight: jest.fn(),
        client: { createFunction, waitUntilActive: jest.fn() },
      };

      await expect(deployNewLambdaFunction(
        plan,
        { approveCreate: true, expectedZipSha256: "b".repeat(64) },
        dependencies,
      )).rejects.toThrow("Approved ZIP SHA-256 does not match");
      await writeFile(plan.zipFile, "changed ZIP");
      await expect(deployNewLambdaFunction(
        plan,
        { approveCreate: true, expectedZipSha256: plan.zipSha256 },
        dependencies,
      )).rejects.toThrow("Deployment ZIP changed after planning");
      expect(createFunction).not.toHaveBeenCalled();
    });

    it("rechecks preflight, creates, and waits for Active", async () => {
      const plan = await createPlan();
      const order: string[] = [];
      const client: LambdaCreateClient = {
        createFunction: async (receivedPlan, zipContents) => {
          order.push("create");
          expect(receivedPlan).toBe(plan);
          expect(zipContents.byteLength).toBe(plan.zipSizeBytes);
          return {
            functionArn:
              "arn:aws:lambda:us-east-1:123456789012:function:checkout-fused",
            version: "1",
          };
        },
        waitUntilActive: async (functionName) => {
          order.push("wait");
          expect(functionName).toBe("checkout-fused");
        },
      };

      await expect(deployNewLambdaFunction(
        plan,
        { approveCreate: true, expectedZipSha256: plan.zipSha256 },
        {
          preflight: async () => {
            order.push("preflight");
            return {
              contactsAws: true,
              readOnly: true,
              callerIdentity: {
                account: "123456789012",
                arn: "arn:aws:iam::123456789012:user/tester",
                userId: "AIDATEST",
              },
              roleArn: plan.roleArn,
              availableFunctionNames: [plan.functionName],
            };
          },
          client,
        },
      )).resolves.toEqual({
        action: "created",
        functionName: "checkout-fused",
        functionArn:
          "arn:aws:lambda:us-east-1:123456789012:function:checkout-fused",
        version: "1",
        state: "Active",
        zipSha256: plan.zipSha256,
      });
      expect(order).toEqual(["preflight", "create", "wait"]);
    });

    it("surfaces incomplete create responses", async () => {
      const plan = await createPlan();
      await expect(deployNewLambdaFunction(
        plan,
        { approveCreate: true, expectedZipSha256: plan.zipSha256 },
        {
          preflight: async () => ({
            contactsAws: true,
            readOnly: true,
            callerIdentity: {
              account: "123456789012",
              arn: "arn:aws:iam::123456789012:user/tester",
              userId: "AIDATEST",
            },
            roleArn: plan.roleArn,
            availableFunctionNames: [plan.functionName],
          }),
          client: {
            createFunction: async () => ({
              functionArn: undefined,
              version: undefined,
            }),
            waitUntilActive: async () => undefined,
          },
        },
      )).rejects.toBeInstanceOf(LambdaDeploymentError);
    });

    describe("invokeDeployedLambda", () => {
      function createInvokeClient(
        overrides: Partial<LambdaInvokeClient> = {},
      ): LambdaInvokeClient {
        return {
          getFunctionVersion: async () => "1",
          invoke: async () => ({
            statusCode: 200,
            functionError: undefined,
            executedVersion: "1",
            payload: Buffer.from(JSON.stringify({ ok: true })),
            logResult: Buffer.from("START\nEND\n").toString("base64"),
          }),
          ...overrides,
        };
      }

      it("requires explicit approval before any AWS read or invoke", async () => {
        const getFunctionVersion = jest.fn();
        const invoke = jest.fn();
        await expect(invokeDeployedLambda({
          functionName: "checkout-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: false,
          event: {},
        }, { getFunctionVersion, invoke })).rejects.toThrow("--approve-invoke");
        expect(getFunctionVersion).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
      });

      it("pins the published version and decodes payload and logs", async () => {
        const invoke = jest.fn(async (
          functionName: string,
          qualifier: string,
          payload: Uint8Array,
        ) => {
          expect(functionName).toBe("checkout-fused");
          expect(qualifier).toBe("1");
          expect(JSON.parse(Buffer.from(payload).toString("utf8")))
            .toEqual({ orderId: "order-1" });
          return {
            statusCode: 200,
            functionError: undefined,
            executedVersion: "1",
            payload: Buffer.from(JSON.stringify({ processed: true })),
            logResult: Buffer.from("START\nREPORT\n").toString("base64"),
          };
        });

        await expect(invokeDeployedLambda({
          functionName: "checkout-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: true,
          event: { orderId: "order-1" },
        }, createInvokeClient({ invoke }))).resolves.toEqual({
          functionName: "checkout-fused",
          version: "1",
          statusCode: 200,
          payload: { processed: true },
          logs: "START\nREPORT\n",
        });

      });

      it("rejects version mismatches before invocation", async () => {
        const invoke = jest.fn();
        await expect(invokeDeployedLambda({
          functionName: "checkout-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: true,
          event: {},
        }, createInvokeClient({
          getFunctionVersion: async () => "2",
          invoke,
        }))).rejects.toThrow('Lambda version mismatch: expected "1", got "2"');
        expect(invoke).not.toHaveBeenCalled();
      });

      it("surfaces Lambda function errors with the response payload", async () => {
        await expect(invokeDeployedLambda({
          functionName: "checkout-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: true,
          event: {},
        }, createInvokeClient({
          invoke: async () => ({
            statusCode: 200,
            functionError: "Unhandled",
            executedVersion: "1",
            payload: Buffer.from(JSON.stringify({ errorMessage: "failed" })),
            logResult: undefined,
          }),
        }))).rejects.toThrow("Lambda function error (Unhandled)");
      });

      it("rejects payloads over the synchronous invocation limit", async () => {
        await expect(invokeDeployedLambda({
          functionName: "checkout-fused",
          region: "us-east-1",
          expectedVersion: "1",
          approveInvoke: true,
          event: { content: "a".repeat(6 * 1024 * 1024) },
        }, createInvokeClient())).rejects.toBeInstanceOf(LambdaInvocationError);
      });
    });

    it("cleans only exact Lambda manifest names after approval", async () => {
      const deleteFunction = jest.fn(async () => undefined);
      const client: LambdaCleanupClient = { deleteFunction };
      const manifest = {
        schemaVersion: 1 as const,
        region: "us-east-1",
        functions: [{
          functionName: "checkout-fused",
          zipSha256: "a".repeat(64),
        }],
      };
      await expect(cleanupLambdaManifest(
        manifest,
        { approveDelete: false },
        client,
      )).rejects.toThrow("explicit approval");
      await cleanupLambdaManifest(manifest, { approveDelete: true }, client);
      expect(deleteFunction).toHaveBeenCalledWith("checkout-fused");
    });
  });
});
