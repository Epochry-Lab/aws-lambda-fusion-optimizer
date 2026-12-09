# AWS Lambda Fusion Optimizer

Tools for parsing, optimizing, generating, deploying, and benchmarking AWS Lambda workflows.

## Workflow format

Each workflow has a name and at least one step. A step identifies the Lambda function to run, its dependencies, and an optional condition.

```yaml
name: order-processing
defaults:
  coldStartMs: 100
  invocationMs: 15
steps:
  - id: validate
    function: validate-order
    executionMs: 40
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

## Analyze a workflow

Run the CLI directly during development:

```powershell
npm run dev -- optimize examples\sequential.yaml
```

The output lists structurally safe sequential fusion candidates:

```json
{
  "workflow": "sequential",
  "fusionGroups": [
    {
      "steps": ["validate", "charge", "receipt"],
      "functions": ["validate-order", "charge-payment", "send-receipt"]
    }
  ]
}
```

The current optimizer preserves fan-out, merges, and conditioned steps. It does not yet use execution-time measurements or generate fused Lambda source code.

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
