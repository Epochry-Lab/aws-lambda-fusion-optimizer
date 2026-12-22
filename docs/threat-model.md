# Threat Model

## 1. Scope

This threat model covers:

- Local optimizer CLI
- Workflow definitions and source modules
- Generated Lambda ZIPs
- AWS Lambda and Step Functions deployment
- API Gateway hosted dashboard/API
- Hosted API and worker Lambdas
- S3 artifact bucket
- DynamoDB jobs table
- Management Step Functions workflow
- IAM deployer and execution roles

## 2. Assets

| Asset | Security requirement |
|---|---|
| AWS credentials | Confidentiality, rotation, least privilege |
| Workflow/source code | Confidentiality and integrity |
| Generated ZIPs | Integrity and provenance |
| Definition/ZIP hashes | Integrity |
| Step Functions callback tokens | Strict confidentiality |
| API secret | Confidentiality |
| Job records | Integrity and availability |
| Benchmark reports | Integrity and correct interpretation |
| Cleanup manifests | Integrity; exact resource targeting |

## 3. Trust boundaries

1. Browser to API Gateway
2. API Gateway to API Lambda
3. Lambda to S3/DynamoDB/Step Functions
4. Step Functions to worker Lambda
5. Local workstation to AWS APIs
6. Generated source modules to the packager
7. Human approval to resource-changing operations

## 4. Threats and mitigations

| Threat | Example | Mitigation | Residual risk |
|---|---|---|---|
| Credential exposure | Access-key CSV committed to Git | `.gitignore`, profile storage, CSV removal, documentation | Long-lived local access key remains sensitive |
| Unauthorized API access | Public user reads/approves jobs | Required API secret for non-health routes | Shared secret lacks user identity and fine-grained authorization |
| Callback-token theft | Task token returned by job API | Token redaction and consumed marker | Token still exists internally in DynamoDB |
| Artifact substitution | ZIP changed after approval | SHA-256 plan and approval checks | Compromised local machine can alter plan and approval together |
| Stale Lambda code | S3 key overwritten without stack update | S3 object version pinned in CloudFormation | Manual deployments could ignore versions |
| Existing resource overwrite | Name collision switches to update | Create-only preflight and conflict failure | Human may manually bypass optimizer controls |
| Unsafe fusion | Retry, Catch, paths, branches altered | Conservative candidate rules and ASL validation | Unsupported semantics require manual review |
| Path traversal | Source module escapes source root | Absolute/parent path rejection | Symlink behavior requires additional hardening |
| Supply-chain compromise | Malicious npm dependency bundled | Lockfile, npm audit review, deterministic bundling | No signature/SBOM enforcement yet |
| Excessive IAM | Deployment role can manage unrelated resources | Least-privilege runtime roles and temporary admin removal | Deployment user policy still includes broad Step Functions resources |
| Destructive cleanup | Wildcard deletes unrelated Lambdas | Exact manifest names/ARNs and explicit approvals | Forged manifest could target permitted resources |
| Benchmark side effects | Test invocation charges payment handler | Explicit invoke approval and sandbox test functions | Real business handlers can still have side effects |
| Information leakage in logs | Events/secrets logged | Example handlers avoid secrets; CloudWatch access controlled | Source handlers may log sensitive input |
| Denial of service/cost abuse | Public API submits many jobs | API secret and conservative Lambda limits | No API Gateway throttling/quotas configured yet |
| Replay of approval | Approval endpoint called twice | Job status check and token consumption | Race conditions require conditional DynamoDB updates for production |

## 5. STRIDE summary

### Spoofing

- Risk: caller impersonates an approved user.
- Current control: shared API secret.
- Production recommendation: Cognito/JWT or IAM authorization with identities.

### Tampering

- Risk: workflow, plan, ZIP, or ASL changes after review.
- Controls: versioned S3, deterministic artifacts, canonical hashes, exact approval hashes.

### Repudiation

- Risk: user denies approving a deployment.
- Current control: Step Functions/DynamoDB timestamps and CloudTrail.
- Production recommendation: persist approver identity and immutable audit event.

### Information disclosure

- Risk: task tokens, secrets, workflow source, or account identifiers leak.
- Controls: callback-token redaction, ignored local secret files, private S3, Block Public Access, NoEcho parameter.

### Denial of service

- Risk: repeated jobs or benchmark invocations create cost/load.
- Controls: sample caps, Lambda timeouts, limited job workflow.
- Recommendation: API throttling, reserved concurrency, quotas, WAF if public.

### Elevation of privilege

- Risk: hosted Lambda assumes deployment privileges or passes arbitrary roles.
- Controls: separate runtime/orchestrator/deployer roles.
- Recommendation: permission boundaries and resource-specific IAM conditions.

## 6. Security checklist

- [ ] Remove temporary `AdministratorAccess` from deployer user
- [ ] Rotate or deactivate unused IAM access keys
- [ ] Replace shared API secret with Cognito/JWT or IAM auth
- [ ] Enable API Gateway throttling
- [ ] Add DynamoDB conditional transitions for approvals
- [ ] Restrict Step Functions IAM resources and `iam:PassRole`
- [ ] Set CloudWatch log retention
- [ ] Add S3 lifecycle rules for generated artifacts
- [ ] Add dependency/SBOM scanning to CI
- [ ] Add CloudTrail review and alarms for resource changes
- [ ] Add explicit hosted job ownership/tenant model before multi-user use

## 7. Security conclusion

The project applies strong safeguards for a sandbox optimizer: conservative rewrites, exact hashes, immutable versions, human approval, separate resources, and manifest cleanup. The primary production gap is identity-aware API authorization and stricter least-privilege deployment IAM.
