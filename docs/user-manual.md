# User Manual

## 1. Requirements

- Windows, Linux, or macOS
- Node.js 22 recommended
- npm
- Git
- AWS CLI v2 for AWS operations
- A sandbox AWS account for deployment/benchmark commands

Install dependencies:

```powershell
npm ci
```

Validate the project:

```powershell
npm test -- --runInBand
npm run typecheck
npm run build
```

## 2. Analyze a workflow

```powershell
npm run dev -- optimize examples\sequential.yaml
```

Filter candidates below a minimum estimated improvement:

```powershell
npm run dev -- optimize examples\sequential.yaml --min-improvement 25
```

## 3. Generate fused code

```powershell
npm run dev -- generate examples\sequential.yaml `
  --source-root examples `
  --output-dir generated `
  --zip
```

Outputs:

```text
generated/<function-name>/index.js
generated/<function-name>/fusion-manifest.json
generated/<function-name>.zip
```

## 4. Plan and preflight Lambda deployment

Create a local plan without contacting AWS:

```powershell
npm run dev -- plan-deployment generated\sequential.aws.yaml `
  --source-root examples `
  --output-dir generated
```

Run read-only AWS checks:

```powershell
$env:AWS_PROFILE = "lambda-fusion-test"

npm run dev -- preflight-deployment generated\sequential.aws.yaml `
  --source-root examples `
  --output-dir generated
```

## 5. Guarded Lambda creation

Use the exact reviewed SHA-256 from the plan:

```powershell
npm run dev -- deploy generated\sequential.aws.yaml `
  --source-root examples `
  --output-dir generated `
  --function-name sequential-validate-receipt-fused `
  --expected-zip-sha256 <reviewed-hash> `
  --approve-create
```

## 6. Invoke and compare

Invoke exact version:

```powershell
npm run dev -- invoke-test generated\sequential.aws.yaml `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --approve-invoke
```

Compare original local output with deployed fused output:

```powershell
npm run dev -- compare-output generated\sequential.aws.yaml `
  --source-root examples `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --approve-invoke
```

## 7. Benchmark Lambda

```powershell
npm run dev -- benchmark generated\sequential.aws.yaml `
  --function-name sequential-validate-receipt-fused `
  --payload examples\test-event.json `
  --expected-version 1 `
  --samples 5 `
  --approve-invoke
```

## 8. Step Functions

Analyze ASL:

```powershell
npm run dev -- analyze-state-machine examples\step-functions-sequential.json
```

Apply reviewed rewrites:

```powershell
npm run dev -- rewrite-state-machine examples\step-functions-sequential.json `
  --rewrites examples\step-functions-rewrites.json `
  --output generated\optimized.state-machine.json
```

Create and preflight a deployment plan:

```powershell
npm run dev -- plan-state-machine generated\optimized.state-machine.json `
  --name sequential-optimized `
  --region us-east-1 `
  --role-arn <step-functions-role-arn> `
  --report generated\optimized.state-machine-plan.json
```

Deploy only after reviewing the definition hash:

```powershell
npm run dev -- deploy-state-machine generated\optimized.state-machine-plan.json `
  --expected-definition-sha256 <reviewed-hash> `
  --manifest generated\optimized.state-machine-manifest.json `
  --approve-create
```

## 9. Hosted dashboard

Hosted dashboard:

```text
https://siyhaxrrmb.execute-api.us-east-1.amazonaws.com/
```

Retrieve the sandbox API secret locally:

```text
generated\hosted-api-secret.txt
```

Do not commit or share this value.

Dashboard workflow:

1. Enter and save the API secret.
2. Review the Lambda inventory and add functions to the visual builder.
3. Reorder steps and adjust IDs/execution-time estimates.
4. Synchronize the builder with the JSON editor, or paste custom workflow JSON.
5. Select minimum improvement percentage and submit the job.
6. Use the recent-job list to open and poll the job.
7. Review candidates and metrics.
8. Approve or reject.
9. On approval, watch `DEPLOYING` and then `COMPLETED`.
10. Review the job-specific Lambda name, ARN, version, artifact hash, and deployment report.
11. Clean the job to delete that fused Lambda, its log group, and job artifacts.

The hosted deployment worker currently permits real deployment only for the reviewed demo chain. Other Lambda combinations can be analyzed but will fail the deployment compatibility check instead of receiving an incompatible artifact.

## 10. Hosted packaging/deployment

Build hosted ZIP files:

```powershell
npm run package:hosted
```

Follow [AWS hosted MVP setup](../AWS_HOSTED_MVP_SETUP.md) for infrastructure details.

## 11. Cleanup

Delete only resources listed in exact manifests:

```powershell
npm run dev -- cleanup-lambdas generated\lambda-current.manifest.json `
  --approve-delete
```

```powershell
npm run dev -- cleanup-state-machine generated\optimized.state-machine-manifest.json `
  --expected-definition-sha256 <manifest-hash> `
  --approve-delete
```

Delete the hosted CloudFormation stack after presentations:

```powershell
aws cloudformation delete-stack `
  --stack-name lambda-fusion-hosted-mvp `
  --profile lambda-fusion-test `
  --region us-east-1
```

The imported S3 bucket, DynamoDB table, and IAM roles remain and must be removed separately if no longer needed.

## 12. Troubleshooting

| Error | Resolution |
|---|---|
| `aws is not recognized` | Restart the terminal after installing AWS CLI, or use the full executable path |
| Invalid security token | Reconfigure or refresh the named AWS profile |
| Access denied | Add the exact missing action; avoid permanent administrator access |
| Lambda name exists | Use create-only fresh name or clean the exact test resource |
| ZIP hash mismatch | Regenerate the plan and review the new hash |
| Function output mismatch | Do not deploy; inspect the first differing JSON path |
| No `REPORT` line | Ensure invocation requested `LogType: Tail` |
| Dashboard returns 401 | Enter the correct local API secret |
| Job has no plan | Wait until status becomes `WAITING_FOR_APPROVAL` |
| State machine alias deletion fails | Ensure exact alias ARN and delete permission are present |
