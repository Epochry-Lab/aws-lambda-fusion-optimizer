# AWS Lambda Fusion Optimizer

Tools for parsing, optimizing, generating, deploying, and benchmarking AWS Lambda workflows.

Final project materials are available in [docs/](./docs/README.md), including the report, slides, architecture, benchmark charts, user manual, threat model, cost analysis, and demo runbook.

## Workflow format

Each workflow has a name and at least one step. A step identifies the Lambda function to run, its dependencies, and an optional condition.

```yaml
name: order-processing
defaults:
  coldStartMs: 100
  invocationMs: 15
handoff: output-to-event
deployment:
  region: us-east-1
  roleArn: arn:aws:iam::123456789012:role/lambda-fusion-example
  runtime: nodejs22.x
  architecture: arm64
  timeoutSeconds: 30
  memoryMb: 128
steps:
  - id: validate
    function: validate-order
    executionMs: 40
    source:
      module: functions/validate/index.js
      export: handler
  - id: charge
    function: charge-payment
    executionMs: 80
    dependsOn: [validate]
  - id: notify
    function: send-notification
    executionMs: 30
    dependsOn: [charge]
    condition: payment.status == "approved"
```

`coldStartMs` estimates the delay to prepare a cold Lambda instance. `invocationMs` estimates the delay between workflow-managed function calls. `executionMs` is the function's own running time. All timings use milliseconds and must be zero or greater.

`dependsOn` defaults to an empty list. Graph-level rules such as unique IDs, existing dependencies, and cycle detection are handled after parsing.

`source.module` identifies a local JavaScript module relative to a future source root, and `source.export` identifies its handler export. Source metadata is optional for analysis but will be required for code generation. The parser validates the metadata shape; it does not check file existence yet.

With `handoff: output-to-event`, the original Lambda event goes to the first handler, and each handler's returned value becomes the next handler's event. The same Lambda context will be passed to every handler.

`deployment` is optional for analysis and generation, but required by deployment planning. Runtime defaults to `nodejs22.x`, architecture to `arm64`, timeout to 30 seconds, and memory to 128 MB. Region and execution-role ARN must be explicit.

## Analyze a workflow

Run the CLI directly during development:

```powershell
npm run dev -- optimize examples\sequential.yaml
```

The output lists structurally safe sequential fusion candidates:

```json
{
  "workflow": "sequential",
  "minimumImprovementPercent": 0,
  "fusionGroups": [
    {
      "proposedFunctionName": "sequential-validate-receipt-fused",
      "steps": ["validate", "charge", "receipt"],
      "functions": ["validate-order", "charge-payment", "send-receipt"],
      "sources": [
        { "module": "functions/validate/index.js", "export": "handler" },
        { "module": "functions/charge/index.js", "export": "handler" },
        { "module": "functions/receipt/index.js", "export": "handler" }
      ],
      "selectionReason": "Selected because the steps form an unconditional one-to-one chain.",
      "originalResponseMs": 495,
      "fusedResponseMs": 265,
      "estimatedSavingsMs": 230,
      "estimatedImprovementPercent": 46.46
    }
  ]
}
```

For an unfused sequential group, each function contributes one cold start, one invocation delay, and its execution time. A fused group keeps one cold start and one invocation delay while preserving the sum of execution times.

These values are estimates based on the measurements supplied in the workflow file. They are not benchmark results.

Filter out candidates below a minimum estimated improvement:

```powershell
npm run dev -- optimize examples\sequential.yaml --min-improvement 25
```

The threshold must be between 0 and 100. It defaults to 0, so candidates are not filtered unless the option is supplied.

`proposedFunctionName` is deterministic: workflow name, first step, last step, then `fused`. Unsupported characters become hyphens, and the result is limited to the AWS Lambda function-name maximum of 64 characters.

The current optimizer uses supplied timing measurements for sequential estimates while preserving fan-out, merges, and conditioned steps. It generates locally runnable fused handlers, but does not yet create standalone AWS packages or model branch and fan-out latency.

## Generate a local fused handler

Generate a runnable CommonJS mediator for every accepted fusion group:

```powershell
npm run dev -- generate examples\sequential.yaml `
  --source-root examples `
  --output-dir generated `
  --zip
```

The sequential example produces:

```text
generated\sequential-validate-receipt-fused\index.js
generated\sequential-validate-receipt-fused.zip
```

The generated `handler(event, context)` awaits each source handler in order. The original event goes to the first handler, each returned value becomes the next event, and the last value is returned.

The generator validates that source paths stay inside `--source-root`, every module can be loaded, and every configured export is a function. It copies selected handler files into the artifact and writes `fusion-manifest.json`:

```text
generated\sequential-validate-receipt-fused\
  index.js
  fusion-manifest.json
  source\functions\validate\index.js
  source\functions\charge\index.js
  source\functions\receipt\index.js
```

The mediator uses relative imports, so the artifact no longer depends on the original source root. Each copied entry handler is bundled with its local imports and npm dependencies by esbuild. `@aws-sdk/*` imports remain external because AWS Lambda Node.js runtimes provide AWS SDK v3.

With `--zip`, the archive contains `index.js`, `fusion-manifest.json`, and `source/` directly at its root. Entries are sorted and use a fixed timestamp, so unchanged inputs produce the same ZIP bytes. The unpacked directory is kept for inspection.

## Plan AWS deployment

Generate ZIPs and print the exact create-only AWS intent:

```powershell
npm run dev -- plan-deployment examples\sequential.yaml `
  --source-root examples `
  --output-dir generated
```

The command reports runtime, architecture, region, role, handler, timeout, memory, ZIP path, byte size, and SHA-256. It prints `"contactsAws": false` and does not call AWS or modify existing functions.

## Run read-only AWS preflight

After configuring AWS credentials, verify the caller identity, IAM role, and create-only function-name availability:

```powershell
npm run dev -- preflight-deployment examples\sequential.yaml `
  --source-root examples `
  --output-dir generated
```

Preflight only calls `sts:GetCallerIdentity`, `iam:GetRole`, and `lambda:GetFunction`. It fails if a planned function name already exists and never creates, updates, or deletes AWS resources.

## Create a new Lambda

Deployment requires explicit approval of one exact planned function and ZIP hash:

```powershell
npm run dev -- deploy examples\sequential.yaml `
  --source-root examples `
  --output-dir generated `
  --function-name sequential-validate-receipt-fused `
  --expected-zip-sha256 <hash-from-plan-deployment> `
  --approve-create
```

The command regenerates the ZIP, verifies its SHA-256 against both the plan and supplied approval, reruns strict read-only preflight, calls Lambda `CreateFunction`, publishes version 1, and waits until the function is `Active`. It never updates or overwrites an existing function.

## Invoke a deployed test function

Invoke one exact published version with a JSON test event:

```powershell
npm run dev -- invoke-test examples\sequential.yaml `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --approve-invoke
```

The command verifies the published version with `GetFunction`, then uses synchronous `Invoke` with tail logs. It decodes the JSON response and CloudWatch log tail, and fails explicitly when Lambda reports `FunctionError`.

## Compare original and fused output

Run the original local handlers and exact deployed version with the same event:

```powershell
npm run dev -- compare-output generated\sequential.aws.yaml `
  --source-root examples `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --approve-invoke
```

The comparison uses exact deep equality after JSON normalization. A mismatch fails and reports the first differing JSON path, such as `$.charged`.

## Benchmark observed Lambda samples

Collect five immediate version-pinned samples:

```powershell
npm run dev -- benchmark generated\sequential.aws.yaml `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --samples 5 `
  --approve-invoke
```

The command parses Lambda `REPORT` logs and summarizes execution duration, billed duration, and initialization duration when present. Immediate samples are labeled `observed-not-controlled-cold-warm`; they do not guarantee a cold start or a warm environment.

## Plan original-function comparison resources

Generate one standalone ZIP per original workflow step, run read-only preflight, and save the detailed ignored plan:

```powershell
npm run dev -- plan-original-deployment generated\sequential.aws.yaml `
  --source-root examples `
  --output-dir generated `
  --report generated\original.deployment-plan.json
```

This command does not create resources. It produces deterministic original-function ZIPs and create-only plans for later approved deployment.

After deploying approved original comparison functions, save a five-sample comparison report:

```powershell
npm run dev -- benchmark-comparison generated\sequential.aws.yaml `
  --fused-function sequential-validate-receipt-fused `
  --original-name-suffix async `
  --payload examples\test-event.json `
  --expected-version 1 `
  --samples 5 `
  --report generated\comparison.benchmark.json `
  --approve-invoke
```

The report compares client-observed end-to-end time, summed Lambda duration, and summed billed duration. It is not a Step Functions benchmark because the benchmark client performs the original sequential orchestration.

## Step Functions integration

Analyze a local Amazon States Language definition:

```powershell
npm run dev -- analyze-state-machine examples\step-functions-sequential.json
```

Apply reviewed rewrites and save a deterministic definition/hash:

```powershell
npm run dev -- rewrite-state-machine examples\step-functions-sequential.json `
  --rewrites examples\step-functions-rewrites.json `
  --output generated\optimized.state-machine.json
```

The recursive analyzer supports Task, Choice, Pass, Wait, Succeed, Fail, Map, and Parallel structures. It discovers eligible chains inside Map item processors and Parallel branches. Only direct Lambda Task ARNs with default data flow and no Retry, Catch, Parameters, ResultPath, InputPath, OutputPath, or other transformations are automatically fusible.

Deployment always creates a separate optimized STANDARD state machine, publishes a version, and creates an alias. It does not modify the original state machine. Plans and manifests use canonical definition SHA-256 approval. Cleanup deletes only exact alias/state-machine ARNs or Lambda names listed in saved manifests.

State-machine benchmark reports compare exact outputs and execution duration over five runs by default. Transition-cost estimates use a configurable/current pricing assumption and are estimates, not billing records.

## AWS-hosted MVP

The hosted MVP packages the optimizer as an AWS service:

```text
HTTP API -> API Lambda -> DynamoDB/S3 -> Management Step Functions -> Worker Lambda
```

Build hosted artifacts:

```powershell
npm run package:hosted
```

Artifacts are written under ignored `generated\hosted\`:

```text
api.zip
worker.zip
hosted-mvp.yaml
```

The hosted API supports:

- `GET /health`
- `GET /lambdas`
- `GET /jobs`
- `POST /jobs`
- `GET /jobs/{jobId}`
- `GET /jobs/{jobId}/plan`
- `GET /jobs/{jobId}/report`
- `POST /jobs/{jobId}/approve`
- `POST /jobs/{jobId}/reject`
- `DELETE /jobs/{jobId}`

The management workflow persists the submitted workflow, analyzes it, stores the plan, waits for a callback approval, and marks the job completed or rejected. See [AWS_HOSTED_MVP_SETUP.md](./AWS_HOSTED_MVP_SETUP.md) for the parallel AWS Console setup and integration values.

All non-health API routes require the `x-fusion-api-key` header configured through the CloudFormation `ApiSecret` NoEcho parameter. Callback task tokens are stored internally in DynamoDB and are never returned by the public API.

The existing guarded CLI remains the complete generic deployment, benchmark, Step Functions rewrite, and cleanup engine. For the hosted demonstration workflow, dashboard approval creates a fresh `lambda-fusion-job-<job-id>` Lambda from a reviewed, versioned S3 artifact, verifies its SHA-256, publishes a version, waits until Active, and records its ARN/version/status in the job. Dashboard cleanup deletes only that job-specific fused Lambda, its log group, and its S3 job artifacts; the original Lambda functions are never modified.

### Hosted dashboard

The API root serves a responsive management dashboard for:

- Viewing and filtering Lambda functions in the AWS account.
- Building an ordered workflow visually by selecting Lambda functions.
- Editing step IDs, execution-time estimates, order, and generated JSON.
- Submitting raw workflow JSON or builder-generated JSON.
- Viewing recent jobs and opening job details.
- Viewing fusion candidates and estimated savings.
- Approving or rejecting plans.
- Viewing deployment name, ARN, published version, artifact hash, and report.
- Cleaning the job-specific fused Lambda, log group, and S3 artifacts.

The hosted demo artifact is compatible only with the reviewed three-function demo chain. Other workflows can be analyzed, but incompatible plans are refused at deployment rather than receiving the wrong prebuilt artifact.

Enter the locally stored API secret in the dashboard before using protected actions. The secret is kept in browser local storage for this sandbox demo; use Cognito/JWT or IAM authorization for production.

## Examples

| File | Structure | Expected result |
|---|---|---|
| `examples\sequential.yaml` | Three one-to-one steps | One fusion group containing all three steps |
| `examples\fanout.yaml` | One step splits into two branches | No fusion groups; parallelism is preserved |
| `examples\conditional.yaml` | A conditioned middle step | No fusion groups; condition boundaries are preserved |

Try each example:

```powershell
npm run dev -- optimize examples\sequential.yaml
npm run dev -- optimize examples\fanout.yaml
npm run dev -- optimize examples\conditional.yaml
```

## Validation

```powershell
npm test -- --runInBand
npm run typecheck
npm run build
```
