import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { createHostedApiHandler } from "../src/hosted/api-handler";
import type { OptimizationJob } from "../src/hosted/contracts";
import { dashboardHtml } from "../src/hosted/dashboard";
import type { HostedRepository } from "../src/hosted/repository";
import { createHostedWorkerHandler } from "../src/hosted/worker-handler";

function memoryRepository(): HostedRepository & {
  json: Map<string, unknown>;
  jobs: Map<string, OptimizationJob>;
} {
  const json = new Map<string, unknown>();
  const jobs = new Map<string, OptimizationJob>();
  return {
    json,
    jobs,
    putJson: async (key, value) => { json.set(key, value); },
    getJson: async (key) => json.get(key),
    getBytes: async (key) => {
      const value = json.get(key);
      return value instanceof Uint8Array
        ? value
        : new TextEncoder().encode(String(value ?? ""));
    },
    deleteObject: async (key) => { json.delete(key); },
    putJob: async (job) => { jobs.set(job.jobId, job); },
    getJob: async (jobId) => jobs.get(jobId),
    listJobs: async (limit) => [...jobs.values()].slice(0, limit),
    updateJob: async (jobId, status, updates = {}) => {
      const current = jobs.get(jobId);
      if (current === undefined) throw new Error("missing job");
      const updated = {
        ...current,
        ...updates,
        status,
        updatedAt: "2026-01-01T00:00:01.000Z",
      } as OptimizationJob;
      jobs.set(jobId, updated);
      return updated;
    },
    patchJob: async (jobId, updates) => {
      const current = jobs.get(jobId);
      if (current === undefined) throw new Error("missing job");
      const updated = {
        ...current,
        ...updates,
        updatedAt: "2026-01-01T00:00:01.000Z",
      } as OptimizationJob;
      jobs.set(jobId, updated);
      return updated;
    },
  };
}

describe("hosted dashboard", () => {
  it("serves syntactically valid browser JavaScript", () => {
    const script = dashboardHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    expect(() => new Function(script!)).not.toThrow();
  });
});

const workflow = {
  name: "hosted",
  defaults: { coldStartMs: 100, invocationMs: 15 },
  steps: [
    { id: "a", function: "a", executionMs: 10 },
    { id: "b", function: "b", executionMs: 20, dependsOn: ["a"] },
  ],
};

describe("hosted optimizer MVP", () => {
  it("submits, persists, and approves a hosted job", async () => {
    const repository = memoryRepository();
    const approvals: Array<{ token: string; approved: boolean }> = [];
    const handler = createHostedApiHandler({
      repository,
      startExecution: async (jobId) => `execution:${jobId}`,
      approveTask: async (token, approved) => {
        approvals.push({ token, approved });
      },
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      createJobId: () => "job-1",
      apiSecret: "test-secret",
    });

    const submitted = await handler({
      requestContext: { http: { method: "POST" } },
      rawPath: "/jobs",
      headers: { "x-fusion-api-key": "test-secret" },
      body: JSON.stringify({ workflow, minimumImprovementPercent: 10 }),
    });
    expect(submitted.statusCode).toBe(202);
    expect(repository.json.get("jobs/job-1/workflow.json")).toEqual(workflow);

    await repository.updateJob("job-1", "WAITING_FOR_APPROVAL", {
      taskToken: "token-1",
      planKey: "jobs/job-1/plan.json",
    });
    const approved = await handler({
      requestContext: { http: { method: "POST" } },
      rawPath: "/jobs/job-1/approve",
      pathParameters: { jobId: "job-1" },
      headers: { "x-fusion-api-key": "test-secret" },
    });
    expect(approved.statusCode).toBe(200);
    expect(approvals).toEqual([{ token: "token-1", approved: true }]);
    expect(approved.body).not.toContain("token-1");
  });

  it("requires the shared secret on non-health routes", async () => {
    const handler = createHostedApiHandler({
      repository: memoryRepository(),
      startExecution: async () => "execution",
      approveTask: async () => undefined,
      now: () => new Date(),
      createJobId: () => "job",
      apiSecret: "secret",
      deleteFunction: async () => undefined,
      deleteLogGroup: async () => undefined,
    });

    await expect(handler({
      requestContext: { http: { method: "GET" } },
      rawPath: "/jobs/job",
      pathParameters: { jobId: "job" },
    })).resolves.toMatchObject({ statusCode: 401 });
  });

  it("serves the dashboard and safely cleans job artifacts", async () => {
    const repository = memoryRepository();
    await repository.putJson("jobs/job/workflow.json", workflow);
    await repository.putJson("jobs/job/plan.json", { fusionGroups: [] });
    await repository.putJob({
      jobId: "job",
      status: "COMPLETED",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workflowKey: "jobs/job/workflow.json",
      planKey: "jobs/job/plan.json",
      minimumImprovementPercent: 0,
    });
    const handler = createHostedApiHandler({
      repository,
      startExecution: async () => "execution",
      approveTask: async () => undefined,
      now: () => new Date(),
      createJobId: () => "job",
      apiSecret: "secret",
    });
    const dashboard = await handler({
      requestContext: { http: { method: "GET" } },
      rawPath: "/",
    });
    expect(dashboard.headers["content-type"]).toContain("text/html");
    expect(dashboard.body).toContain("Lambda Fusion Optimizer");

    const plan = await handler({
      requestContext: { http: { method: "GET" } },
      rawPath: "/jobs/job/plan",
      pathParameters: { jobId: "job" },
      headers: { "x-fusion-api-key": "secret" },
    });
    expect(plan.statusCode).toBe(200);

    const cleaned = await handler({
      requestContext: { http: { method: "DELETE" } },
      rawPath: "/jobs/job",
      pathParameters: { jobId: "job" },
      headers: { "x-fusion-api-key": "secret" },
    });
    expect(JSON.parse(cleaned.body).status).toBe("CLEANED");
    expect(repository.json.size).toBe(0);
  });

  it("analyzes a job and saves its fusion plan", async () => {
    const repository = memoryRepository();
    await repository.putJson("jobs/job-1/workflow.json", workflow);
    await repository.putJob({
      jobId: "job-1",
      status: "SUBMITTED",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workflowKey: "jobs/job-1/workflow.json",
      minimumImprovementPercent: 0,
    });

    const worker = createHostedWorkerHandler(repository);
    const analyzed = await worker({ action: "ANALYZE", jobId: "job-1" });
    expect(analyzed).toMatchObject({
      status: "WAITING_FOR_APPROVAL",
      planKey: "jobs/job-1/plan.json",
    });
    expect(repository.json.get("jobs/job-1/plan.json")).toMatchObject({
      fusionGroups: [{ steps: ["a", "b"] }],
    });
  });

  it("deploys a fresh job-specific fused Lambda after approval", async () => {
    const repository = memoryRepository();
    const artifact = new TextEncoder().encode("artifact");
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(artifact).digest("hex");
    await repository.putJson("hosted/fused-demo.zip", artifact);
    await repository.putJson("jobs/job/plan.json", {
      fusionGroups: [{
        functions: ["a", "b"],
        estimatedSavingsMs: 100,
        estimatedImprovementPercent: 50,
      }],
    });
    await repository.putJob({
      jobId: "job",
      status: "APPROVED",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workflowKey: "jobs/job/workflow.json",
      planKey: "jobs/job/plan.json",
      minimumImprovementPercent: 0,
    });

    const createFunction = jest.fn(async () => ({
      arn: "arn:aws:lambda:us-east-1:123:function:lambda-fusion-job-job",
      version: "1",
    }));
    const waitUntilActive = jest.fn(async () => undefined);
    const worker = createHostedWorkerHandler(repository, {
      artifactKey: "hosted/fused-demo.zip",
      expectedArtifactSha256: hash,
      compatibleFunctions: ["a", "b"],
      client: { createFunction, waitUntilActive },
    });
    await expect(worker({ action: "DEPLOY", jobId: "job" }))
      .resolves.toMatchObject({
        status: "DEPLOYED",
        deployedFunctionName: "lambda-fusion-job-job",
        deployedFunctionVersion: "1",
      });
    expect(createFunction).toHaveBeenCalledWith(
      "lambda-fusion-job-job",
      artifact,
    );
    expect(waitUntilActive).toHaveBeenCalledWith("lambda-fusion-job-job");
    expect(repository.json.get("jobs/job/report.json")).toMatchObject({
      functionName: "lambda-fusion-job-job",
      state: "Active",
    });
  });

  it("rejects deployment for a workflow incompatible with the reviewed artifact", async () => {
    const repository = memoryRepository();
    const artifact = new TextEncoder().encode("artifact");
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(artifact).digest("hex");
    await repository.putJson("hosted/fused-demo.zip", artifact);
    await repository.putJson("jobs/job/plan.json", {
      fusionGroups: [{ functions: ["different-function"] }],
    });
    await repository.putJob({
      jobId: "job",
      status: "APPROVED",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workflowKey: "jobs/job/workflow.json",
      planKey: "jobs/job/plan.json",
      minimumImprovementPercent: 0,
    });
    const worker = createHostedWorkerHandler(repository, {
      artifactKey: "hosted/fused-demo.zip",
      expectedArtifactSha256: hash,
      compatibleFunctions: ["validate-order", "charge-payment", "send-receipt"],
      client: {
        createFunction: async () => ({ arn: "arn", version: "1" }),
        waitUntilActive: async () => undefined,
      },
    });
    await expect(worker({ action: "DEPLOY", jobId: "job" }))
      .rejects.toThrow("not compatible with the reviewed hosted fused artifact");
  });

  it("lists Lambda inventory and recent jobs", async () => {
    const repository = memoryRepository();
    await repository.putJob({
      jobId: "job",
      status: "COMPLETED",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workflowKey: "jobs/job/workflow.json",
      minimumImprovementPercent: 0,
    });
    const handler = createHostedApiHandler({
      repository,
      startExecution: async () => "execution",
      approveTask: async () => undefined,
      now: () => new Date(),
      createJobId: () => "job",
      apiSecret: "secret",
      listLambdas: async () => [{
        functionName: "validate-order",
        functionArn: "arn:validate",
      }],
    });
    const headers = { "x-fusion-api-key": "secret" };
    const lambdas = await handler({
      requestContext: { http: { method: "GET" } },
      rawPath: "/lambdas",
      headers,
    });
    expect(JSON.parse(lambdas.body).functions).toHaveLength(1);
    const jobs = await handler({
      requestContext: { http: { method: "GET" } },
      rawPath: "/jobs",
      headers,
    });
    expect(JSON.parse(jobs.body).jobs).toHaveLength(1);
  });

  it("defines a connected importable CloudFormation template", async () => {
    const template = await readFile(join(
      __dirname,
      "..",
      "infrastructure",
      "hosted-mvp.yaml",
    ), "utf8");
    expect(template).toContain("HostedApiFunction:");
    expect(template).toContain("Type: AWS::Lambda::Function");
    expect(template).toContain("Type: AWS::StepFunctions::StateMachine");
    expect(template).toContain("Type: AWS::ApiGatewayV2::Api");
    expect(template).toContain("ApiEndpoint:");
    expect(template).toContain("GET /lambdas");
    expect(template).toContain("GET /jobs");
  });
});
