import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

import type { OptimizationJob, JobStatus } from "./contracts";

export interface HostedRepository {
  readonly putJson: (key: string, value: unknown) => Promise<void>;
  readonly getJson: (key: string) => Promise<unknown>;
  readonly getBytes: (key: string) => Promise<Uint8Array>;
  readonly deleteObject: (key: string) => Promise<void>;
  readonly putJob: (job: OptimizationJob) => Promise<void>;
  readonly getJob: (jobId: string) => Promise<OptimizationJob | undefined>;
  readonly listJobs: (limit: number) => Promise<readonly OptimizationJob[]>;
  readonly updateJob: (
    jobId: string,
    status: JobStatus,
    updates?: Partial<OptimizationJob>,
  ) => Promise<OptimizationJob>;
  readonly patchJob: (
    jobId: string,
    updates: Partial<OptimizationJob>,
  ) => Promise<OptimizationJob>;
}

export function createHostedRepository(options: {
  readonly bucketName: string;
  readonly tableName: string;
  readonly region?: string;
}): HostedRepository {
  const clientConfig = options.region === undefined ? {} : { region: options.region };
  const s3 = new S3Client(clientConfig);
  const document = DynamoDBDocumentClient.from(
    new DynamoDBClient(clientConfig),
    { marshallOptions: { removeUndefinedValues: true } },
  );
  return {
    putJson: async (key, value) => {
      await s3.send(new PutObjectCommand({
        Bucket: options.bucketName,
        Key: key,
        Body: JSON.stringify(value, null, 2),
        ContentType: "application/json",
        ServerSideEncryption: "AES256",
      }));
    },
    getJson: async (key) => {
      const response = await s3.send(new GetObjectCommand({
        Bucket: options.bucketName,
        Key: key,
      }));
      if (response.Body === undefined) throw new Error(`S3 object has no body: ${key}`);
      return JSON.parse(await response.Body.transformToString("utf8")) as unknown;
    },
    getBytes: async (key) => {
      const response = await s3.send(new GetObjectCommand({
        Bucket: options.bucketName,
        Key: key,
      }));
      if (response.Body === undefined) throw new Error(`S3 object has no body: ${key}`);
      return response.Body.transformToByteArray();
    },
    deleteObject: async (key) => {
      await s3.send(new DeleteObjectCommand({
        Bucket: options.bucketName,
        Key: key,
      }));
    },
    putJob: async (job) => {
      await document.send(new PutCommand({
        TableName: options.tableName,
        Item: job,
        ConditionExpression: "attribute_not_exists(jobId)",
      }));
    },
    getJob: async (jobId) => {
      const response = await document.send(new GetCommand({
        TableName: options.tableName,
        Key: { jobId },
        ConsistentRead: true,
      }));
      return response.Item as OptimizationJob | undefined;
    },
    listJobs: async (limit) => {
      const response = await document.send(new ScanCommand({
        TableName: options.tableName,
        Limit: limit,
      }));
      return (response.Items as OptimizationJob[] | undefined ?? [])
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    },
    updateJob: async (jobId, status, updates = {}) => {
      const now = new Date().toISOString();
      const names: Record<string, string> = {
        "#status": "status",
        "#updatedAt": "updatedAt",
      };
      const values: Record<string, unknown> = {
        ":status": status,
        ":updatedAt": now,
      };
      const sets = ["#status = :status", "#updatedAt = :updatedAt"];
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined || key === "jobId") continue;
        names[`#${key}`] = key;
        values[`:${key}`] = value;
        sets.push(`#${key} = :${key}`);
      }
      const response = await document.send(new UpdateCommand({
        TableName: options.tableName,
        Key: { jobId },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: "ALL_NEW",
      }));
      return response.Attributes as OptimizationJob;
    },
    patchJob: async (jobId, updates) => {
      const now = new Date().toISOString();
      const names: Record<string, string> = { "#updatedAt": "updatedAt" };
      const values: Record<string, unknown> = { ":updatedAt": now };
      const sets = ["#updatedAt = :updatedAt"];
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined || key === "jobId" || key === "status") continue;
        names[`#${key}`] = key;
        values[`:${key}`] = value;
        sets.push(`#${key} = :${key}`);
      }
      const response = await document.send(new UpdateCommand({
        TableName: options.tableName,
        Key: { jobId },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: "ALL_NEW",
      }));
      return response.Attributes as OptimizationJob;
    },
  };
}
