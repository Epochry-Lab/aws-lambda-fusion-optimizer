# AWS-Hosted Optimizer MVP: 45-Minute Parallel Setup

This guide splits the hosted MVP work between the AWS Console setup track and the application implementation track.

The target architecture is:

```text
API Gateway HTTP API
  -> Hosted optimizer API Lambda
  -> DynamoDB job record
  -> S3 workflow, plan, artifact, manifest, and report storage
  -> Optimizer management Step Functions
  -> Analysis, approval, deployment, benchmark, and cleanup workers
```

This is a fully connected sandbox MVP. It is not a production multi-account platform or web dashboard.

## Security rules

- Never paste access keys or secret keys into source files, this document, chat, or Git.
- Keep S3 Block Public Access enabled.
- Do not use the root account.
- Prefer the existing `lambda-fusion-test` CLI profile.
- Do not attach permanent `AdministratorAccess`.
- If temporary sandbox administrator access is used for speed, remove it immediately after deployment and verification.
- Keep the project in `us-east-1` for this setup.

## Parallel track A: AWS Console work

### 1. Create the artifact bucket

Open:

```text
AWS Console -> S3 -> Create bucket
```

Use:

```text
Bucket name: lambda-fusion-optimizer-artifacts-987673220977
Region: us-east-1
```

Settings:

- Block all public access: enabled
- Bucket Versioning: enabled
- Default encryption: SSE-S3
- Object ownership: bucket owner enforced

Create these optional prefixes after creation:

```text
jobs/
artifacts/
reports/
manifests/
```

### 2. Create the jobs table

Open:

```text
AWS Console -> DynamoDB -> Tables -> Create table
```

Use:

```text
Table name: LambdaFusionOptimizationJobs
Partition key: jobId
Partition key type: String
Capacity mode: On-demand
```

Recommended:

- Point-in-time recovery: enabled
- Deletion protection: disabled for the sandbox
- Table encryption: AWS owned key

### 3. Create the hosted optimizer Lambda role

Open:

```text
AWS Console -> IAM -> Roles -> Create role
```

Choose:

```text
Trusted entity: AWS service
Use case: Lambda
Role name: lambda-fusion-hosted-optimizer-execution
```

Attach the managed policy:

```text
AWSLambdaBasicExecutionRole
```

Add this inline policy after the role is created:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "HostedOptimizerArtifacts",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::lambda-fusion-optimizer-artifacts-987673220977",
        "arn:aws:s3:::lambda-fusion-optimizer-artifacts-987673220977/*"
      ]
    },
    {
      "Sid": "HostedOptimizerJobs",
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:987673220977:table/LambdaFusionOptimizationJobs"
    },
    {
      "Sid": "HostedOptimizerReadMetadata",
      "Effect": "Allow",
      "Action": [
        "lambda:GetFunction",
        "lambda:GetFunctionConfiguration",
        "states:DescribeStateMachine",
        "states:DescribeExecution"
      ],
      "Resource": "*"
    },
    {
      "Sid": "HostedOptimizerOrchestrationCallbacks",
      "Effect": "Allow",
      "Action": [
        "states:StartExecution",
        "states:SendTaskSuccess",
        "states:SendTaskFailure"
      ],
      "Resource": "*"
    }
  ]
}
```

Name the inline policy:

```text
LambdaFusionHostedOptimizerPolicy
```

### 4. Create the hosted orchestration role

Open:

```text
AWS Console -> IAM -> Roles -> Create role
```

Choose:

```text
Trusted entity: AWS service
Use case: Step Functions
Role name: lambda-fusion-hosted-orchestrator-execution
```

Add this inline policy. The Lambda ARN wildcard is limited to hosted optimizer workers in this account and region:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeHostedOptimizerWorkers",
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": [
        "arn:aws:lambda:us-east-1:987673220977:function:lambda-fusion-hosted-*",
        "arn:aws:lambda:us-east-1:987673220977:function:lambda-fusion-hosted-*:*"
      ]
    }
  ]
}
```

Name it:

```text
InvokeHostedOptimizerWorkers
```

### 5. Prepare deployer permissions

The `lambda-fusion-deployer` user needs permission to deploy the hosted MVP infrastructure.

Recommended approach: add a temporary managed policy only for the deployment window, then remove it.

Fast sandbox option:

```text
AdministratorAccess
```

If the fast option is used:

1. Attach it immediately before deployment.
2. Deploy and verify the stack.
3. Remove it immediately afterward.
4. Keep the existing project-specific policy for normal use.

Safer alternative: use a dedicated CloudFormation deployment role with permissions for CloudFormation, Lambda, API Gateway v2, Step Functions, S3, DynamoDB, IAM role passing, and CloudWatch Logs.

### 6. Record the handoff values

Provide only these non-secret values:

```text
Artifact bucket name
DynamoDB table ARN
Hosted optimizer Lambda role ARN
Hosted orchestrator Step Functions role ARN
```

Do not provide:

- Access key ID
- Secret access key
- Session token
- Downloaded credential CSV

## Parallel track B: Application implementation

The implementation track will build:

1. Hosted API Lambda
   - Create optimization job
   - Get job status
   - Approve or reject a plan
   - Request cleanup

2. Job persistence
   - DynamoDB status, timestamps, hashes, task token, and result references
   - S3 workflow definitions, plans, reports, manifests, and artifacts

3. Optimizer management workflow
   - Validate request
   - Import/analyze workflow
   - Generate plan
   - Wait for approval
   - Generate/deploy resources
   - Benchmark and compare outputs
   - Mark success or clean up on failure

4. Infrastructure definition
   - API Gateway HTTP API
   - Lambda functions
   - Management Step Functions
   - Environment variables
   - IAM integration
   - CloudWatch logs

5. Tests and deployment package
   - Unit tests
   - Local handler tests
   - Infrastructure validation
   - Deterministic deployment artifacts

## Final integration checklist

Before deployment:

- [ ] S3 bucket exists and is private/versioned
- [ ] DynamoDB table is Active
- [ ] Optimizer role trusts Lambda
- [ ] Orchestrator role trusts Step Functions
- [ ] Optimizer role has S3/DynamoDB/callback permissions
- [ ] Orchestrator role can invoke hosted worker Lambdas
- [ ] AWS CLI profile points to the sandbox account
- [ ] No credentials are stored in Git

After deployment:

- [ ] API health/status request succeeds
- [ ] A job can be submitted
- [ ] Workflow analysis result is written to S3
- [ ] Job status is written to DynamoDB
- [ ] Management workflow reaches waiting-for-approval
- [ ] Approval resumes the workflow
- [ ] Benchmark/report path completes
- [ ] Cleanup removes only manifest-listed test resources
- [ ] Temporary AdministratorAccess is removed if it was used

## Values to return at the join point

Return this template with values filled in:

```text
AWS_REGION=us-east-1
ARTIFACT_BUCKET=lambda-fusion-optimizer-artifacts-987673220977
JOBS_TABLE_ARN=arn:aws:dynamodb:us-east-1:987673220977:table/LambdaFusionOptimizationJobs
OPTIMIZER_ROLE_ARN=arn:aws:iam::987673220977:role/lambda-fusion-hosted-optimizer-execution
ORCHESTRATOR_ROLE_ARN=arn:aws:iam::987673220977:role/lambda-fusion-hosted-orchestrator-execution
```

No secret values should be included.

#AWS CONFIGURATION
AWS_REGION=us-east-1

ARTIFACT_BUCKET=lambda-fusion-optimizer-artifacts-987673220977

JOBS_TABLE_ARN=arn:aws:dynamodb:us-east-1:987673220977:table/LambdaFusionOptimizationJobs

OPTIMIZER_ROLE_ARN=arn:aws:iam::987673220977:role/lambda-fusion-test-execution

ORCHESTRATOR_ROLE_ARN=arn:aws:iam::987673220977:role/lambda-fusion-hosted-orchestrator-execution

## Implementation Analysis and Work Completed

During this phase, I focused on preparing the AWS environment required to support the hosted version of the Lambda Fusion Optimizer. The main objective was to establish the cloud resources and permissions needed for the application to store optimization artifacts, manage job information, and support communication between the different AWS services.

I configured an S3 bucket to serve as the storage location for project artifacts. This provides a centralized place to keep the files generated or required during the optimization process.

I also configured a DynamoDB table named `LambdaFusionOptimizationJobs` to maintain job-related information. This allows the application to keep track of optimization jobs and update their status as the workflow progresses.

On the access-management side, I worked on the IAM configuration. I added the required permissions to the Lambda execution role so that the application can interact with the S3 bucket, access the DynamoDB table, and communicate with the orchestration services. I also prepared the Step Functions execution role and its Lambda invocation permissions to support communication with the worker functions.

For deployment, I configured the deployer user's access so that the required AWS resources can be managed during setup. Administrator access was used temporarily to avoid permission-related interruptions during configuration and should be removed once deployment is complete and the required permissions have been verified.

Overall, this work establishes the initial AWS infrastructure and access-control foundation for the hosted MVP. It moves the project beyond a locally configured implementation and prepares it for deployment and integration testing in AWS. The next important step is to connect the application components, verify that the services can communicate correctly, and test the complete optimization workflow using actual jobs.

