# AWS Lambda Fusion Optimizer

## Presentation Deck

---

## Slide 1 — Project

### AWS Lambda Fusion Optimizer

**Goal:** Automatically identify safe Lambda chains, generate fused functions, verify correctness, deploy safely, and measure improvement.

```text
Analyze -> Plan -> Generate -> Deploy -> Verify -> Benchmark -> Clean up
```

---

## Slide 2 — Motivation

Separate Lambda functions improve modularity but add boundaries:

- Cold-start opportunities
- Workflow orchestration delay
- JSON serialization and handoff overhead
- More Step Functions transitions
- More network calls during client orchestration

Example:

```text
validate -> charge -> receipt
```

Can become:

```text
validate-charge-receipt-fused
```

---

## Slide 3 — Safety problem

Fusion must not change behavior.

Unsafe cases include:

- Parallel work becoming sequential
- Conditions being skipped
- Retry/Catch behavior disappearing
- InputPath/OutputPath changes
- Several incoming/outgoing graph edges
- Cyclic or missing dependencies

**Decision:** use conservative rules and human approval.

---

## Slide 4 — Local architecture

![Local architecture](./assets/local-architecture.svg)

Core modules:

- Zod workflow parser
- Dependency graph
- Fusion engine
- Latency model
- Code generator
- esbuild bundler
- ZIP packager
- AWS deployment/preflight/benchmark tools

---

## Slide 5 — Fusion rule

A chain is selected only when:

- Every source has one dependent
- Every destination has one dependency
- No selected step has a condition
- At least two functions exist in the chain

Step Functions automatic fusion is stricter:

- Direct Lambda Task ARN
- Default data flow
- No Retry, Catch, Parameters, ResultPath, InputPath, or OutputPath

---

## Slide 6 — Latency estimate

Original chain:

$$
T_o = \sum T_i + n(T_c + T_v)
$$

Fused chain:

$$
T_f = \sum T_i + T_c + T_v
$$

Example estimate:

- Original: 495 ms
- Fused: 265 ms
- Saving: 230 ms
- Improvement: 46.46%

---

## Slide 7 — Safe deployment

Deployment controls:

- Read-only preflight
- New-resource creation by default
- Exact function/state-machine name
- Exact ZIP/ASL SHA-256 approval
- Published immutable versions
- Step Functions aliases
- Output equality checks
- Exact manifest-based cleanup

Original workflows are never silently overwritten.

---

## Slide 8 — Step Functions support

Recursive analyzer supports:

- Task
- Choice
- Pass / Wait
- Succeed / Fail
- Map iterators and item processors
- Parallel branches

Reviewed rewrites preserve surrounding transitions and produce canonical hashes.

---

## Slide 9 — Real AWS results

![Benchmark comparison](./assets/benchmark-comparison.svg)

Step Functions median duration:

```text
Original:  550 ms
Optimized: 207 ms
Improvement: 62.36%
```

Outputs were exactly equivalent.

---

## Slide 10 — Transition cost

Original workflow:

```text
3 transitions/execution
$0.075 per 1,000 executions (estimate)
```

Optimized workflow:

```text
1 transition/execution
$0.025 per 1,000 executions (estimate)
```

Estimated transition-cost reduction: **66.67%**.

---

## Slide 11 — AWS-hosted MVP

![Hosted architecture](./assets/hosted-architecture.svg)

Features:

- HTTP API
- Browser dashboard
- DynamoDB job tracking
- Private/versioned S3 artifacts
- Step Functions human approval callback
- Approve/reject flows
- Plan viewing and artifact cleanup

---

## Slide 12 — Security finding

Live testing exposed callback task tokens in early public job responses.

Fixes applied:

- Tokens redacted from all public responses
- Protected API routes require a sandbox secret
- Tokens marked consumed after use
- Lambda updates pinned to exact S3 object versions
- Unauthorized requests return HTTP 401

Lesson: live integration testing reveals issues unit tests may miss.

---

## Slide 13 — Validation

- 91 automated tests
- Strict TypeScript check
- Production build
- CloudFormation deployment
- Live API approve/reject flow
- Exact output comparison
- Lambda benchmark
- Step Functions benchmark
- Verified sandbox cleanup

---

## Slide 14 — Limitations

- Conservative automatic fusion
- No automatic fusion across complex data transforms/retry policies
- Five-sample benchmark
- Native packages may need Linux CodeBuild
- Hosted dashboard uses shared secret, not Cognito
- Hosted management workflow currently focuses on analysis and approval

---

## Slide 15 — Conclusion

The project demonstrates a safe, measurable optimization lifecycle:

```text
Correctness first
Integrity-bound approval
Real AWS measurement
Rollback-safe separation
Hosted visibility and approval
```

Observed Step Functions improvement: **62.36% median duration reduction** with equivalent output.
