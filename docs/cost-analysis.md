# Cost Analysis

## 1. Scope and disclaimer

This analysis documents the project cost model and observed resource usage. AWS prices vary by region and can change. Values below are estimates, not billing records. Confirm current AWS pricing before production decisions.

## 2. Lambda fusion effects

Fusion can affect cost through:

- Fewer Lambda invocations
- Different billed duration
- Different memory requirement
- Larger deployment package
- Fewer workflow orchestration transitions

The project currently models response time, then reports measured billed duration separately.

## 3. Observed Lambda billing

Five client-sequential samples produced median billed duration:

| Variant | Invocations per workflow | Median summed billed duration |
|---|---:|---:|
| Original | 3 | 55 ms |
| Fused | 1 | 16 ms |

Observed median billed-duration reduction:

$$
55 - 16 = 39\text{ ms}
$$

$$
\frac{39}{55}\times100 = 70.91\%
$$

This result applies to the test functions, memory setting, runtime, and observed environments. A fused production function may require more memory, offsetting some savings.

## 4. Step Functions transitions

The verified example changed from three Task transitions to one.

Using the project's illustrative Standard Workflow pricing assumption of:

```text
$0.025 per 1,000 state transitions
```

Estimated cost per 1,000 workflow executions:

| Variant | Transitions/execution | Transitions/1,000 executions | Estimate |
|---|---:|---:|---:|
| Original | 3 | 3,000 | $0.075 |
| Optimized | 1 | 1,000 | $0.025 |

Estimated saving:

$$
$0.075 - $0.025 = $0.050\text{ per 1,000 executions}
$$

Estimated transition-cost reduction:

$$
66.67\%
$$

## 5. Hosted MVP resource categories

The hosted MVP can incur costs from:

| Service | Cost driver | Current usage pattern |
|---|---|---|
| API Gateway HTTP API | Requests and data transfer | Demo job/status/approval calls |
| Lambda | Invocations and GB-seconds | API and worker Lambdas |
| Step Functions Standard | State transitions | Analyze, approval, completion/rejection |
| DynamoDB on-demand | Read/write request units and storage | One small job record per run |
| S3 | Storage, PUT/GET/DELETE, versioned objects | Workflow, plan, hosted ZIPs |
| CloudWatch Logs | Ingested/stored logs | API/worker execution logs |
| CloudFormation | No direct stack charge | Creates managed resources |

For a brief university demonstration at low request volume, these services are typically low cost and may fall partly within free-tier allowances. Do not rely on free tier without checking the account.

## 6. Cost controls

- Delete temporary Lambda and Step Functions resources after experiments.
- Use exact manifest cleanup.
- Configure CloudWatch retention rather than indefinite storage.
- Add S3 lifecycle expiration for job artifacts and old object versions.
- Use DynamoDB on-demand for low/unpredictable demo traffic.
- Cap benchmark samples.
- Avoid provisioned concurrency unless measuring it explicitly.
- Set Lambda memory/timeout intentionally.
- Remove unused hosted stack after presentation if not needed.
- Configure AWS Budgets and cost alerts.

## 7. Cost model limitations

- Lambda request and compute pricing are not calculated from current regional rates.
- Step Functions transition estimate excludes free-tier effects and pricing changes.
- Data transfer, CloudWatch, S3 versions, and API Gateway are not included in optimizer improvement percentages.
- Cold-start behavior and billed duration vary.
- Native dependencies or larger memory allocations can change cost materially.
- Benchmark sample size is small.

## 8. Conclusion

For the tested sequential workflow, fusion reduced both measured billed duration and Step Functions transition count. The strongest defensible result is structural: one Lambda invocation and one workflow transition replaced three of each while preserving output. Production cost decisions require current-price calculations and workload-specific measurements.
