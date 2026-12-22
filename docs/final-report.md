# AWS Lambda Fusion Optimizer

## Final Project Report

### Abstract

Serverless workflows are commonly assembled from multiple AWS Lambda functions. This structure promotes modularity, but each separate invocation may add orchestration delay, serialization overhead, billing transitions, and cold-start latency. The AWS Lambda Fusion Optimizer analyzes workflow structure, identifies conservative fusion opportunities, estimates potential improvement, generates fused handlers, validates behavior, and supports guarded deployment and benchmarking on AWS.

The completed project provides a local TypeScript CLI and an AWS-hosted analysis MVP. The local system parses workflow YAML and Amazon States Language, validates dependency graphs, generates deterministic deployment artifacts, performs hash-bound human-approved AWS changes, compares original and fused outputs, benchmarks Lambda and Step Functions variants, and cleans resources through exact manifests. The hosted MVP exposes an HTTP API and dashboard backed by Lambda, Step Functions, S3, and DynamoDB.

Real AWS experiments on a three-function sequential workflow showed exact output equivalence. A Step Functions benchmark with five executions per variant observed a median duration reduction from 550 ms to 207 ms, or 62.36%. The optimized workflow also reduced estimated Standard Workflow transitions from three to one, corresponding to an illustrative transition cost reduction from $0.075 to $0.025 per 1,000 executions under the stated pricing assumption.

## 1. Problem

A sequential workflow may execute as:

```text
validate -> charge -> receipt
```

When each operation is a separate Lambda function, the workflow pays the platform cost of each boundary. Function fusion converts a safe chain into one handler:

```text
fused(validate, charge, receipt)
```

Fusion is unsafe when it changes observable behavior. Parallel branches may become sequential, conditional paths may change, retries and catches may disappear, or state input/output transformations may be lost. The optimizer therefore uses conservative structural rules and explicit human approval rather than attempting speculative rewrites.

## 2. Objectives

The project objectives were to:

1. Parse and validate human-readable serverless workflow definitions.
2. Build a dependency graph and reject invalid relationships.
3. Identify structurally safe sequential fusion candidates.
4. Estimate response-time improvement before deployment.
5. Generate runnable fused Lambda handlers.
6. Bundle dependencies and produce deterministic ZIP artifacts.
7. Create guarded AWS deployment plans with integrity hashes.
8. Verify exact output equivalence.
9. Benchmark original and optimized AWS executions.
10. Import, analyze, rewrite, deploy, version, benchmark, and clean Step Functions workflows.
11. Provide an AWS-hosted analysis and approval service with a web dashboard.

## 3. Design

### 3.1 Workflow contract

The YAML contract captures:

- Workflow name.
- Lambda step identifiers and function names.
- Dependencies and optional conditions.
- Measured or estimated function execution time.
- Default cold-start and invocation latency.
- Local module and export metadata.
- Deployment region, IAM role, runtime, architecture, timeout, and memory.

Zod validates untrusted runtime input and derives TypeScript types from the same definitions.

### 3.2 Graph model

`WorkflowGraph` indexes steps by ID and stores dependency and dependent relationships. Construction rejects:

- Duplicate step IDs.
- Missing dependencies.
- Self-dependencies.
- Cycles.

The graph allows the optimizer to inspect both incoming and outgoing degree without repeatedly scanning the workflow array.

### 3.3 Conservative fusion rule

A candidate chain is accepted when:

- Each source step has exactly one dependent.
- Each destination step has exactly one dependency.
- No selected step contains a condition.
- The chain contains at least two functions.

For Step Functions, the rules are stricter. Automatic fusion requires direct Lambda Task ARNs, one-to-one transitions, and default data flow. Tasks with `Retry`, `Catch`, `InputPath`, `OutputPath`, `Parameters`, `ResultPath`, credentials, or other behavior-changing fields are excluded.

### 3.4 Latency model

For $n$ unfused sequential functions:

$$
T_{original} = \sum_{i=1}^{n} T_{execution,i} + n(T_{cold} + T_{invoke})
$$

For the fused handler:

$$
T_{fused} = \sum_{i=1}^{n} T_{execution,i} + T_{cold} + T_{invoke}
$$

The estimated improvement is:

$$
Improvement\% = \frac{T_{original} - T_{fused}}{T_{original}} \times 100
$$

These values are planning estimates, not substitutes for measured AWS results.

### 3.5 Generated handler

The generated mediator uses output-to-event handoff:

```javascript
exports.handler = async (event, context) => {
  let currentEvent = event;
  currentEvent = await handler0(currentEvent, context);
  currentEvent = await handler1(currentEvent, context);
  currentEvent = await handler2(currentEvent, context);
  return currentEvent;
};
```

Every handler is awaited. This normalizes synchronous handlers and Promise-returning handlers.

### 3.6 Packaging

Esbuild bundles each handler with local and npm dependencies. AWS SDK v3 modules remain external because supported Lambda Node.js runtimes provide them. The packager creates deterministic ZIP files with sorted entries and fixed timestamps, allowing reproducible SHA-256 approval.

### 3.7 AWS safety controls

The deployment process includes:

- Read-only STS, IAM, Lambda, and Step Functions preflight.
- Create-only defaults.
- Exact function or state-machine selection.
- Explicit approval flags.
- Exact ZIP or definition SHA-256 confirmation.
- Published versions rather than implicit `$LATEST` use.
- Separate optimized state machines rather than overwriting originals.
- Aliases routing to immutable versions.
- Exact manifest-based cleanup.

## 4. Step Functions support

The Amazon States Language engine supports recursive analysis of:

- Task
- Choice
- Pass
- Wait
- Succeed
- Fail
- Map (`Iterator` and `ItemProcessor`)
- Parallel branches

It reports unsupported future state types instead of deleting them. Reviewed rewrite instructions identify an exact nested path, ordered state list, and fused Lambda ARN. The rewriter clones the source definition, verifies that the chain remains safe, applies the replacement, validates all transitions, and emits canonical source and optimized hashes.

## 5. AWS-hosted MVP

The hosted architecture contains:

- API Gateway HTTP API.
- Hosted API Lambda.
- Hosted worker Lambda.
- DynamoDB jobs table.
- Private versioned S3 artifact bucket.
- Management Step Functions workflow.
- CloudWatch logs.
- Web dashboard served by the API Lambda.

The hosted flow is:

```text
submit -> persist -> analyze -> persist plan -> wait for approval
       -> approve/reject -> complete/reject
```

Protected routes require a shared sandbox API secret. Callback task tokens are stored internally and redacted from API responses. Lambda package updates are pinned to S3 object versions.

## 6. Evaluation

### 6.1 Correctness

The original handler chain and deployed fused Lambda processed the same event. JSON-normalized outputs were exactly equal. The Step Functions original and optimized variants also produced exactly equal outputs for every measured sample.

### 6.2 Client-sequential Lambda comparison

Five samples per variant produced these median results:

| Metric | Original | Fused |
|---|---:|---:|
| Client-observed wall-clock | 3040.24 ms | 990.85 ms |
| Summed Lambda duration | 53.59 ms | 15.44 ms |
| Summed billed duration | 55 ms | 16 ms |

Median wall-clock improvement was 67.41%. This experiment includes local network round trips and is not equivalent to Step Functions orchestration.

### 6.3 Step Functions comparison

Five executions per state-machine alias produced:

| Metric | Original | Optimized |
|---|---:|---:|
| Median duration | 550 ms | 207 ms |
| Average duration | 700.4 ms | 291.6 ms |
| State transitions | 3 | 1 |

Median duration improvement was 62.36%. Under the illustrative Standard Workflow transition price used by the project, estimated transition cost per 1,000 executions decreased from $0.075 to $0.025.

## 7. Testing

The final repository contains 91 automated tests across 11 suites. Validation includes:

- Parser and schema errors.
- Graph construction and cycle detection.
- Fusion boundaries.
- Latency calculations.
- CLI behavior.
- Generated handler execution.
- ZIP extraction and reproducibility.
- AWS preflight and guarded deployment clients.
- Lambda invocation and log decoding.
- Output comparison and benchmark statistics.
- Recursive Step Functions analysis and rewriting.
- State-machine versions, aliases, benchmarking, and cleanup.
- Hosted API, worker, persistence, infrastructure, approval, rejection, and dashboard routes.

The build, strict TypeScript check, hosted packaging, CloudFormation deployment, and live AWS flows were also verified.

## 8. Security

Important controls include:

- No credentials in source control.
- Private S3 storage with encryption and versioning.
- Least-privilege execution roles.
- Hash-bound approvals.
- Version-pinned invocation.
- Callback-token redaction.
- Shared-secret protection for sandbox API routes.
- Exact manifest cleanup.
- Original resource preservation.

Production deployment should replace the shared API secret with IAM or Cognito/JWT authorization and rotate/delete long-lived IAM access keys.

## 9. Limitations

- Automatic fusion is intentionally conservative.
- Complex Step Functions data transformations and error policies are not fused automatically.
- Native Node.js dependencies may require Linux/architecture-specific CodeBuild packaging.
- Five-sample benchmarks are demonstrations, not statistically rigorous studies.
- Cost estimates are assumptions, not AWS billing records.
- The hosted workflow currently performs analysis and approval orchestration; guarded deployment and benchmark engines remain available through the CLI rather than broad hosted worker permissions.
- The dashboard is a sandbox UI, not a multi-user production application.

## 10. Conclusion

The project demonstrates a complete and safety-focused path from workflow analysis to measured AWS optimization. It does not merely predict a benefit: it generates code, creates deterministic artifacts, deploys versioned resources, verifies output equality, measures original and optimized workflows, and cleans exact resources afterward. The hosted MVP makes the analysis and approval experience accessible through AWS and a browser dashboard while preserving conservative boundaries for resource-changing operations.

## References

1. Lee, S., Yoon, D., Yeo, S., and Oh, S. “Mitigating Cold Start Problem in Serverless Computing with Function Fusion.” *Sensors*, 21(24), 8416, 2021. DOI: `10.3390/s21248416`.
2. AWS Lambda Developer Guide. AWS documentation for runtimes, quotas, versions, invocation, and deployment packages.
3. AWS Step Functions Developer Guide. AWS documentation for Amazon States Language, versions, aliases, executions, and service quotas.
4. Amazon API Gateway, Amazon S3, Amazon DynamoDB, AWS IAM, AWS CloudFormation, and Amazon CloudWatch documentation.

AWS service behavior and pricing should be checked against current official documentation before production use.
