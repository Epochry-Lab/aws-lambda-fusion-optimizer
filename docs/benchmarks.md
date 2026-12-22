# Benchmark Results

## Methodology

Two AWS experiments were conducted with the same example event and exact published Lambda versions.

### Client-sequential comparison

- Original: three separate Lambda invocations issued sequentially by the local benchmark client.
- Optimized: one fused Lambda invocation.
- Samples: five per variant.
- Output: exact JSON equality required for every sample.
- Limitation: local network/API round trips dominate wall-clock measurements.

### Step Functions comparison

- Original: STANDARD workflow with three version-pinned Lambda Task states.
- Optimized: separate STANDARD workflow with one version-pinned fused Lambda Task state.
- Both state machines published version 1 and used a `TEST` alias.
- Samples: five executions per alias.
- Output: exact equality required.
- Transition cost: estimated from explicit transition counts using $0.025 per 1,000 transitions.

## Client-sequential results

| Metric | Original chain | Fused Lambda | Change |
|---|---:|---:|---:|
| Median wall-clock | 3040.24 ms | 990.85 ms | -2049.39 ms |
| Average wall-clock | 3223.46 ms | 1002.19 ms | -2221.27 ms |
| Median Lambda duration | 53.59 ms | 15.44 ms | -38.15 ms |
| Median billed duration | 55 ms | 16 ms | -39 ms |
| Samples with initialization | 1 | 0 | — |

Median wall-clock improvement:

$$
\frac{3040.24 - 990.85}{3040.24} \times 100 = 67.41\%
$$

## Step Functions results

| Metric | Original workflow | Optimized workflow | Change |
|---|---:|---:|---:|
| Minimum duration | 454 ms | 190 ms | -264 ms |
| Median duration | 550 ms | 207 ms | -343 ms |
| Maximum duration | 1447 ms | 570 ms | -877 ms |
| Average duration | 700.4 ms | 291.6 ms | -408.8 ms |
| Transitions per execution | 3 | 1 | -2 |

Median duration improvement:

$$
\frac{550 - 207}{550} \times 100 = 62.36\%
$$

Estimated Standard Workflow transition cost per 1,000 executions:

| Variant | Estimated cost |
|---|---:|
| Original | $0.075 |
| Optimized | $0.025 |
| Estimated saving | $0.050 |

## Charts

![Benchmark comparison](./assets/benchmark-comparison.svg)

Machine-readable summary: [benchmark-data.csv](./assets/benchmark-data.csv)

## Interpretation

- Exact output equality was observed in both experiments.
- Fewer remote Lambda boundaries reduced client-observed time substantially.
- Fusing the three Task states reduced Step Functions orchestration transitions by two-thirds.
- The Step Functions experiment provides the more representative workflow comparison because orchestration occurred inside AWS.
- Five samples are sufficient for a demo but not for publication-quality confidence intervals.
- Initialization was not controlled. A sample is treated as initialization-bearing only when Lambda reports `Init Duration`.
- Estimated transition costs are assumptions, not AWS invoices.

## Reproducibility commands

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

```powershell
npm run dev -- benchmark-state-machines `
  --original-alias-arn <original-alias-arn> `
  --optimized-alias-arn <optimized-alias-arn> `
  --payload examples\test-event.json `
  --report generated\step-functions.state-machine-benchmark.json `
  --original-transitions 3 `
  --optimized-transitions 1 `
  --samples 5 `
  --approve-execute
```
