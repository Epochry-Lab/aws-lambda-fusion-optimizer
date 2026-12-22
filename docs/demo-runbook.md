# Demo Runbook and Video Script

## Goal

Demonstrate the optimizer from workflow input through hosted analysis and approval, then show verified AWS benchmark results.

Recommended duration: 5–7 minutes. A short recorded video can use the first four chapters and remain under one minute.

## Pre-demo checklist

- [ ] Hosted stack is `UPDATE_COMPLETE`
- [ ] API and worker Lambdas are Active
- [ ] Dashboard opens
- [ ] Local API secret is available but not visible on screen
- [ ] Example workflow JSON is loaded in dashboard
- [ ] Terminal font is readable
- [ ] Browser notifications and credentials are hidden
- [ ] `npm test -- --runInBand` has passed

## Chapter 1 — Problem and architecture (45 seconds)

Show [hosted architecture](./assets/hosted-architecture.svg).

Say:

> A serverless workflow is modular, but every function boundary can add cold-start, invocation, serialization, and Step Functions transition overhead. This optimizer finds conservative sequential chains, generates fused handlers, verifies output equivalence, and measures the result in AWS.

Expected visual outcome:

- API Gateway, Lambda, Step Functions, S3, and DynamoDB are visible.

## Chapter 2 — Local analysis (60 seconds)

Run:

```powershell
npm run dev -- optimize examples\sequential.yaml
```

Point out:

- `validate`, `charge`, and `receipt`
- Proposed fused function name
- Original estimate: 495 ms
- Fused estimate: 265 ms
- Estimated improvement: 46.46%

Expected outcome:

```text
One eligible fusion group
```

## Chapter 3 — Hosted dashboard (90 seconds)

Open:

```text
https://siyhaxrrmb.execute-api.us-east-1.amazonaws.com/
```

Steps:

1. Enter the API secret privately; do not reveal it in the recording.
2. Select **Load example**.
3. Click **Analyze workflow**.
4. Show the generated Job ID.
5. Wait for `WAITING_FOR_APPROVAL`.
6. Show fusion-candidate metrics and plan JSON.
7. Click **Approve**.
8. Show status progress through `DEPLOYING` to `COMPLETED`.
9. Show the fresh job-specific Lambda name, ARN, version, and artifact hash.
10. Open Lambda Console and show `lambda-fusion-job-<job-id>` beside the three original functions.
11. Use **Clean job artifacts** after recording to delete the generated fused Lambda, log group, and job files.

Expected outcome:

- Unauthorized API access is impossible without the secret.
- No callback token appears on screen.
- Workflow and plan are persisted.
- Approval resumes Step Functions and creates a fresh fused Lambda.
- Cleanup leaves the original Lambdas untouched.

## Chapter 4 — Real benchmark evidence (60 seconds)

Show [benchmark comparison](./assets/benchmark-comparison.svg).

Explain:

```text
Original Step Functions median: 550 ms
Optimized median: 207 ms
Median improvement: 62.36%
Transitions: 3 -> 1
Exact outputs: equal
```

Mention that five samples are a demonstration, not a publication-quality study.

## Chapter 5 — Safety controls (45 seconds)

Show:

- Hash approval fields in CLI output
- Version/alias manifests
- Cleanup commands

Say:

> The optimizer does not overwrite production resources by default. It creates separate resources, pins immutable versions, requires exact artifact hashes, compares outputs, and deletes only resources listed in reviewed manifests.

## Chapter 6 — Testing and conclusion (30 seconds)

Run:

```powershell
npm test -- --runInBand
```

Expected:

```text
91 tests passed
```

Finish with:

> The project demonstrates safe, measurable Lambda fusion locally, through Step Functions, and as an AWS-hosted approval service.

## Short video shot list

For a video under one minute:

1. **0–10 s:** Dashboard title and workflow JSON.
2. **10–25 s:** Submit and show `WAITING_FOR_APPROVAL`.
3. **25–38 s:** Show candidate metrics and approve.
4. **38–48 s:** Show `DEPLOYING`, `COMPLETED`, and the new Lambda name.
5. **48–60 s:** Show benchmark chart with 62.36% improvement.

## Privacy rules for recording

- Do not show API secret.
- Do not show AWS access keys or credential files.
- Avoid exposing account-specific ARNs unless acceptable for the presentation.
- Do not display Step Functions callback tokens.
- Use the sandbox account only.

## Expected vs. actual evidence checklist

| Expected | Verification |
|---|---|
| Health endpoint responds | Live `GET /health` passed |
| Unauthorized request rejected | HTTP 401 verified |
| Job reaches approval | Live workflow reached `WAITING_FOR_APPROVAL` |
| Approval completes job | Live workflow reached `COMPLETED` |
| Rejection rejects job | Live workflow reached `REJECTED` |
| Plan stored | S3 plan object verified |
| Job stored | DynamoDB record verified |
| Tokens remain private | Public responses checked after hardening |
| Dashboard works | Live HTML and API routes verified |
| Optimized output correct | Exact equality verified |
| Performance improves | Step Functions median improved 62.36% |
