# AWS Lambda Fusion Optimizer

Tools for parsing, optimizing, generating, deploying, and benchmarking AWS Lambda workflows.

## Workflow format

Each workflow has a name and at least one step. A step identifies the Lambda function to run, its dependencies, and an optional condition.

```yaml
name: order-processing
steps:
  - id: validate
    function: validate-order
  - id: charge
    function: charge-payment
    dependsOn: [validate]
  - id: notify
    function: send-notification
    dependsOn: [charge]
    condition: payment.status == "approved"
```

`dependsOn` defaults to an empty list. Graph-level rules such as unique IDs, existing dependencies, and cycle detection are handled in later stages.
