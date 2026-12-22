# Project Memory

This document records important concepts, decisions, and progress for the AWS Lambda Fusion Optimizer. It should be updated after each approved checkpoint.

## Project goal

The project reads a workflow made of AWS Lambda functions, studies how those functions depend on one another, and identifies functions that may be safely combined.

In plain language, several small Lambda functions may currently call one another in a fixed sequence. Every call can add network delay and cost. If compatible functions are combined into one larger function, some of that overhead may be removed.

The optimizer must preserve the original workflow behavior. It should not combine functions when doing so could change branching, conditions, or execution order.

## Planned data flow

```text
YAML file
  -> YAML parser
  -> workflow schema validation
  -> dependency graph
  -> fusion optimizer
  -> optimization result
  -> generated code or deployment plan
```

In plain language:

1. The user describes a workflow in a YAML file.
2. The parser turns that text into data the program can use.
3. The schema checks that the data has the required shape.
4. The graph represents which functions must run before others.
5. The optimizer searches for functions that can be safely combined.
6. Later stages generate or deploy the optimized workflow.

## Checkpoint 1: Workflow schema

Status: complete

The workflow schema is defined in `src/parser/workflow-parser.ts` with Zod.

### What is a schema?

A schema is a set of rules describing valid input. It is similar to a form that says which fields are required and what kind of answer each field accepts.

For this project, a workflow must have:

- A non-empty `name`.
- At least one item in `steps`.

Each step must have:

- A non-empty `id` that identifies the step.
- A non-empty `function` naming the Lambda function.
- A `dependsOn` list, which defaults to an empty list.
- An optional `condition` describing when the step should run.

### Where is the schema used?

The schema is used immediately after YAML is parsed. Invalid data is rejected before it reaches the graph or optimizer.

```text
YAML text -> ordinary JavaScript data -> Zod schema -> trusted Workflow
```

In plain language, the schema is a security guard at the entrance. It checks that the workflow has the expected pieces before allowing it into the rest of the application.

### Why use Zod?

Zod provides both runtime validation and TypeScript types from one definition.

- Runtime validation checks real YAML input while the application is running.
- TypeScript types help detect programming mistakes while developing the application.
- Keeping both in one definition reduces the chance that the validation rules and code types disagree.

### What the schema does not validate

The schema validates the shape of one workflow and its fields. It does not yet compare steps with one another.

The graph-validation checkpoint will handle:

- Duplicate step IDs.
- Dependencies that refer to missing steps.
- Steps that depend on themselves.
- Dependency cycles.

These rules belong to the graph stage because they describe relationships between multiple steps rather than the shape of one field.

## Checkpoint 2: YAML file parsing

Status: complete

The parser now accepts either YAML text through `parseWorkflowYaml` or a file path through `parseWorkflowFile`.

### How parsing works

```text
File path -> read text -> YAML.parse -> unknown data -> Zod schema -> Workflow
```

In plain language, reading YAML is like translating a written form into an object the program can inspect. Translation alone does not prove that the form is complete, so the translated value is still treated as unknown until the schema approves it.

### Why are parsing and validation both needed?

YAML parsing checks grammar. For example, it detects an unclosed list. Schema validation checks meaning and required fields. For example, it detects a step with no Lambda function name.

The parser reports these as different messages:

- `Workflow contains invalid YAML` means the YAML text cannot be translated.
- `Workflow has invalid fields` means translation worked, but the resulting data broke the workflow contract.

### Why does the file function return a Promise?

Reading a file involves waiting on the operating system. `parseWorkflowFile` is asynchronous and returns a Promise so the program can wait without blocking other work.

## Checkpoint 3: Dependency graph construction

Status: complete

`WorkflowGraph` converts the workflow's step list into lookup tables for steps, dependencies, and dependents.

### What is a graph?

A graph contains nodes and edges. In this project, each workflow step is a node. A dependency between two steps is an edge.

```text
validate -> charge -> receipt
```

The arrow means the step on the left must finish before the step on the right can run.

### Why build another representation?

The YAML format is convenient for humans, but repeatedly searching its step array would be inefficient and harder to read. The graph builds maps once, allowing later code to ask direct questions:

- `getStep("charge")`: find one step by ID.
- `getDependencies("charge")`: find what must run before `charge`.
- `getDependents("charge")`: find what may run after `charge`.

In plain language, the YAML is a written itinerary. The graph is a route map built from that itinerary so the optimizer can quickly inspect connections in either direction.

### Why store both directions?

The workflow file directly stores dependencies, such as `charge depends on validate`. The graph also calculates the reverse relationship, such as `validate has charge as a dependent`. Fusion analysis needs both questions, so calculating the reverse map once keeps later operations simple.

### Current boundary

This checkpoint constructs the graph but does not decide whether every connection is valid. Invalid relationships are handled in checkpoint 4.

## Checkpoint 4: Graph validation

Status: complete

The `WorkflowGraph` constructor now validates relationships before building its lookup maps. Invalid workflows throw a `WorkflowGraphError` with a message that identifies the problem.

### Why validate before building the graph?

The graph uses step IDs as map keys. If two steps share an ID, one could silently replace the other. A missing dependency would create an arrow pointing nowhere. Validating first prevents the application from building and using a misleading map.

In plain language, the program checks the route instructions before drawing the route map.

### Rules checked

- Every step ID must be unique.
- Every dependency must refer to an existing step.
- A step cannot depend on itself.
- Dependencies cannot form a cycle.

### What is a dependency cycle?

A cycle means a group of steps waits forever:

```text
prepare waits for deliver
deliver waits for charge
charge waits for prepare
```

No step can begin because each one needs another step in the same loop to finish first. The error includes the path, such as `prepare -> deliver -> charge -> prepare`, to help the user repair the workflow.

### How cycle detection works

The validator walks dependency paths using depth-first search. It tracks completed steps and steps on the path currently being explored. Reaching a step already on the current path proves that the path loops back on itself.

## Checkpoint 5: Fusion-chain detection

Status: complete

The fusion engine finds maximal chains of ordinary functions where every connection is one-to-one. Conditioned steps and branch boundaries are excluded from this first version.

### Research basis

The initial rule follows Lee et al., "Mitigating Cold Start Problem in Serverless Computing with Function Fusion" (Sensors, 2021, DOI `10.3390/s21248416`). The paper states that consecutive ordinary functions can be fused to remove the second function's cold-start and invocation delays. It also warns that fusing parallel work may increase response time by forcing parallel functions to run sequentially.

The paper uses a richer model with execution times, cold-start latency, invocation latency, fan-out concurrency, nested workflows, and conditional branch probabilities. The current project schema does not contain those measurements yet. Therefore, this checkpoint implements only the part supported by our present data instead of claiming to reproduce the complete optimization algorithm.

### Current safety rule

Two adjacent steps can belong to the same fusion group only when:

- The earlier step has exactly one dependent.
- The later step has exactly one dependency.
- Neither step has a condition.

The engine keeps following that rule to produce a maximal group containing at least two steps.

In plain language, fusion is currently allowed only on a single-lane road. The engine stops when the road splits, when roads merge, or when a condition acts like a traffic gate.

### Why preserve branches?

Two branches may run at the same time. Combining them into one normal function could make them run one after another. That may save a cold start but take longer overall. Until execution-time and concurrency data are modeled, preserving existing parallelism is the safer choice.

### Current limitation

The paper can decide whether some fan-outs and conditional branches are worth fusing by comparing latency saved against execution time added. This implementation cannot make that calculation yet. It reports only structurally safe sequential candidates.

## Checkpoint 6: CLI integration

Status: complete

The `optimize` command connects the implemented pipeline:

```text
workflow file -> parser -> graph validation -> fusion detection -> JSON output
```

Run it during development with:

```text
npm run dev -- optimize examples\sequential.yaml
```

In plain language, the CLI is the project's front desk. It accepts the file path from the terminal, sends the workflow through each internal stage, and prints the result for the user.

### Why output JSON?

JSON is readable by people and easy for scripts, build pipelines, or future tools to process. The result includes step IDs for understanding the workflow and function names for later code generation.

### Error behavior

Parsing and graph errors are printed to standard error, and the process sets exit code `1`. A failing exit code tells shells and CI systems that optimization did not succeed.

### Reference implementation decision

The paper authors' `AWS-Lambda-Fusion-Automation` repository was reviewed as research prior art. It uses a richer nested chain format and generates deployable fused Lambda code. This project will keep its current flat DAG architecture and will not copy or become schema-compatible with that repository. Useful concepts may be adopted independently in future checkpoints when required by this project's scope.

## Checkpoint 7: Examples and end-to-end tests

Status: complete

Every example file now runs through the same complete analysis pipeline used by the CLI:

```text
read file -> parse YAML -> validate schema -> build graph -> validate graph -> detect fusion groups
```

### What each example teaches

- `sequential.yaml` demonstrates the positive case. Its three one-to-one steps form one maximal fusion group.
- `fanout.yaml` demonstrates preserved parallelism. The optimizer returns no fusion group because one step splits into two dependents.
- `conditional.yaml` demonstrates a condition boundary. The optimizer returns no fusion group because the chain cannot cross a conditioned step.

In plain language, these examples act like three driving tests: a clear single-lane road, a fork in the road, and a controlled gate. The optimizer proceeds only on the clear single-lane road.

### Why test examples separately from small unit tests?

Unit tests check one class or function at a time. End-to-end tests check that real files can pass through all implemented layers together. They catch integration errors such as mismatched formats, incorrect paths, or modules that work alone but not as a pipeline.

## Checkpoint 8: Workflow timing measurements

Status: complete

The workflow format now records the measurements needed for later latency estimates.

### `executionMs`

Each step has its own execution time. This is the time spent running the function's application code. It does not include waiting for Lambda to start or waiting for the workflow service to invoke the function.

In plain language, this is the time the worker spends doing the actual job.

### `coldStartMs`

This workflow default estimates the extra delay when the cloud platform must prepare a new Lambda environment before running a function.

In plain language, this is the time required to open and prepare the workshop before work begins.

### `invocationMs`

This workflow default estimates the delay between separate function calls, including workflow orchestration and passing data to the next function.

In plain language, this is the handoff time between two workers.

### Why are cold-start and invocation timings workflow defaults?

This first model assumes the same platform-level delays for every function, matching the simplifying assumption used in the referenced paper. Function execution time remains step-specific because different functions perform different amounts of work.

### Why require non-negative finite numbers?

Time cannot be negative, and values such as infinity cannot produce meaningful response-time estimates. The schema rejects those values before optimization begins.

### Current boundary

This checkpoint records and validates measurements only. The next checkpoint will define and test the equations that use them.

## Checkpoint 9: Sequential response-time estimation

Status: complete

Each structurally safe fusion group now includes its estimated cold response time before fusion, after fusion, and the difference between them.

### Original response time

For a sequential group with $n$ functions, the unfused estimate is:

$$
T_{original}
=
\sum_{i=1}^{n} T_{execution,i}
+ n(T_{cold-start} + T_{invocation})
$$

Every function runs separately, so every function pays one cold-start delay and one invocation delay.

### Fused response time

The fused estimate is:

$$
T_{fused}
=
\sum_{i=1}^{n} T_{execution,i}
+ T_{cold-start}
+ T_{invocation}
$$

The application code still performs the same work, so execution times are added unchanged. The group is now invoked as one Lambda, so it pays the platform delays once.

### Example

For execution times of 40, 80, and 30 ms, a 100 ms cold start, and a 15 ms invocation delay:

$$
T_{original} = 40 + 80 + 30 + 3(100 + 15) = 495\text{ ms}
$$

$$
T_{fused} = 40 + 80 + 30 + 100 + 15 = 265\text{ ms}
$$

$$
T_{saved} = 495 - 265 = 230\text{ ms}
$$

In plain language, all three jobs still take 150 ms of actual work. Fusion removes two workshop startups and two handoffs, saving 230 ms in this estimate.

### Important limitation

These numbers are model estimates, not real benchmark measurements. They currently apply only to the sequential candidates selected by the conservative structural rules.

## Checkpoint 10: Fusion scoring and filtering

Status: complete

Each fusion candidate now reports its estimated percentage improvement:

$$
Improvement\% = \frac{T_{original} - T_{fused}}{T_{original}} \times 100
$$

For the sequential example:

$$
\frac{495 - 265}{495} \times 100 \approx 46.46\%
$$

In plain language, the percentage describes how much of the original estimated response time fusion removes. Milliseconds show the absolute saving, while the percentage makes candidates of different sizes easier to compare.

### Minimum-improvement filter

The CLI accepts `--min-improvement <percent>`. Only candidates meeting or exceeding the threshold are printed. The default is 0%, preserving existing behavior.

For example, a 50% threshold removes the 46.46% sequential candidate from the output:

```text
npm run dev -- optimize examples\sequential.yaml --min-improvement 50
```

The threshold must be a finite number from 0 through 100. Invalid input produces an explicit error rather than silently choosing a default.

### Zero-duration edge case

If the original estimate is zero, percentage improvement is defined as 0% to avoid division by zero. There is no response time to reduce in that case.

## Checkpoint 11: Fusion-plan metadata

Status: complete

Each accepted candidate now includes a proposed function name, its selection reason, and the minimum improvement threshold used by the CLI.

### Proposed function name

The naming pattern is:

```text
workflow-firstStep-lastStep-fused
```

For the sequential example, the name is:

```text
sequential-validate-receipt-fused
```

The same input always produces the same name. This makes plans repeatable and easier to compare in source control or automation.

### AWS-compatible sanitization

AWS Lambda function names allow letters, numbers, hyphens, and underscores, with a maximum length of 64 characters. Unsupported characters are replaced with hyphens, repeated hyphens are collapsed, and the result is limited to 64 characters.

In plain language, the proposed name is cleaned into a label AWS can accept.

### Selection reason

The plan states that the candidate was selected because it forms an unconditional one-to-one chain. This explains the structural safety decision separately from the timing estimate.

### Threshold metadata

The top-level result includes `minimumImprovementPercent`. This records the acceptance rule used to create the visible plan. A plan filtered at 50% can therefore be distinguished from one produced with the default 0% threshold.

### Current boundary

This is planning metadata only. No source files, deployment packages, or AWS resources are generated yet.

## Checkpoint 12: Source-handler and handoff contract

Status: complete

Workflow steps can now identify a local source module and the handler exported by that module:

```yaml
source:
  module: functions/validate/index.js
  export: handler
```

### Local module

`source.module` is the module path relative to a source root that will be supplied to the future generator. The workflow parser validates that the text is non-empty but does not check whether the file exists yet.

In plain language, the module path tells the generator which file contains the worker's code.

### Handler export

`source.export` identifies the function exported by that module. It must be a valid JavaScript identifier, such as `handler` or `processOrder`.

In plain language, a module may contain several tools; the export name identifies the exact tool to call.

### Output-to-event handoff

The workflow explicitly uses:

```yaml
handoff: output-to-event
```

The first source handler receives the original Lambda event. Its return value becomes the event for the second handler, and the process repeats until the last handler returns the fused Lambda result. The same Lambda context object is passed to every handler.

```text
original event -> handler A -> output A -> handler B -> output B
```

In plain language, every worker hands its completed result directly to the next worker as the next job input.

### Why is source metadata optional for now?

Analysis and planning do not need source files. Keeping `source` optional allows the optimizer to analyze workflows before source code is available. The future generation command will reject an accepted group when any step lacks source metadata.

### Current boundary

No modules are loaded and no fused handler is produced in this checkpoint. File resolution, missing-export errors, and generated mediator code belong to the next checkpoint.

## Checkpoint 13: Runnable local fused-handler generation

Status: complete

The `generate` command now creates one CommonJS mediator handler for each accepted fusion group.

```text
npm run dev -- generate examples\sequential.yaml \
  --source-root examples \
  --output-dir generated
```

### How the generated mediator works

The generated handler imports each configured source export and calls the handlers in workflow order:

```text
event -> handler 1 -> handler 2 -> handler 3 -> return result
```

Every call is awaited. This supports handlers that return a value immediately as well as handlers that return a Promise. The same Lambda context is supplied to every call.

In plain language, the mediator is a supervisor that gives the first worker the original job, waits for completion, passes the result to the next worker, and finally returns the last result.

### Validation before writing files

The generator checks every accepted group before creating artifacts:

- Every selected step must contain source metadata.
- Module paths must be relative.
- Resolved paths must remain inside the supplied source root.
- Every source module must load successfully.
- Every configured export must be a function.

Validation happens before writing any handler so a bad group does not leave a partially generated plan.

### Output layout

Each group receives its own directory:

```text
output-directory/
  proposed-function-name/
    index.js
```

The exported Lambda handler is always `handler`.

### Current limitation

At checkpoint 13, generated files referenced source modules by absolute local paths. They were executable locally but not portable. Checkpoint 14 removes that limitation for the selected handler files.

## Checkpoint 14: Portable source-file packaging

Status: complete

Each generated artifact now copies its selected handler files under a `source` directory while preserving their paths relative to the configured source root.

```text
artifact/
  index.js
  fusion-manifest.json
  source/
    functions/
      validate/index.js
      charge/index.js
      receipt/index.js
```

### Relative mediator imports

The generated mediator imports `./source/...` paths rather than absolute paths from the developer's computer. The artifact therefore continues to work after the original source root is removed.

In plain language, the combined function now carries copies of its workers instead of storing directions back to the original workshop.

### Preserved source paths

Source paths are kept beneath the artifact's `source` directory. This avoids collisions when different handlers use the same filename, such as several `index.js` files.

### Fusion manifest

`fusion-manifest.json` records:

- The proposed function name.
- The AWS-style handler value `index.handler`.
- The handoff rule.
- Every step ID, copied module path, and export name.

The manifest is machine-readable metadata for later ZIP creation, deployment, and auditing.

### Portability test

The automated test generates an artifact from a temporary source root, deletes that original root, then loads and runs the generated handler. This proves the selected handler files no longer depend on their original locations.

### Current limitation

Only the configured handler files are copied. If a handler imports another local file or an npm package, that dependency is not included yet. Recursive dependency bundling is the next checkpoint.

## Checkpoint 15: Dependency bundling

Status: complete

Each configured handler is now bundled with esbuild before it is written into the artifact. The bundle includes relative local modules and npm packages used by that handler.

### Why use a bundler?

JavaScript dependencies can be loaded through many patterns and can themselves import more files. A custom text search for `require()` would miss valid cases and could package an incomplete function. Esbuild follows the dependency graph using JavaScript module rules and emits one self-contained CommonJS file per configured handler.

In plain language, esbuild follows every ingredient reference in a worker's instructions and packs those ingredients into the worker's copied file.

### In-memory preparation

All selected handlers are validated and bundled in memory before artifact files are written. If any handler has a missing dependency or cannot compile, generation fails without creating a partially updated artifact.

### Local and npm dependency example

The validation example handler imports a local `trace-helper.js`, which imports the npm package `yaml`. The generated validation handler contains both dependencies inside its bundle. The portability test deletes the original source tree and still executes the complete fused handler successfully.

### AWS SDK v3

Imports matching `@aws-sdk/*` are left external. Supported AWS Lambda Node.js runtimes provide AWS SDK v3, so excluding it reduces artifact size. A later deployment configuration should ensure the selected runtime provides the required SDK version.

### Current limitation

The artifact is a portable directory, not a ZIP archive. Native Node.js addons and runtime-specific binary dependencies may also require platform-aware builds, which are outside this initial bundling checkpoint.

## Checkpoint 16: AWS Lambda deployment ZIP

Status: complete

The `generate` command accepts `--zip` and creates one ZIP beside every generated artifact directory.

```text
generated/
  sequential-validate-receipt-fused/
  sequential-validate-receipt-fused.zip
```

### ZIP root layout

Lambda expects the handler file at the archive root for the configured `index.handler` value. The ZIP therefore contains:

```text
index.js
fusion-manifest.json
source/...
```

It does not wrap these files in an extra top-level directory.

In plain language, AWS can open the package and immediately find the front door named `index.js`.

### Reproducible archives

ZIP entries are sorted and assigned a fixed timestamp. Generating the same artifact twice produces identical ZIP bytes. Reproducible output makes checksums, reviews, caching, and deployment comparisons reliable.

### Validation

The test opens the ZIP, checks its exact paths, extracts it to a clean directory, imports `index.js`, and executes `index.handler`. This verifies the archive layout and runtime behavior rather than only checking that a ZIP file exists.

### Current boundary

The ZIP is suitable as a Lambda code payload for ordinary JavaScript dependencies. It is not deployed yet. Native addons may require Linux-compatible builds, and external AWS SDK usage depends on the selected Lambda runtime.

## Checkpoint 17: AWS deployment contract and plan

Status: complete

The workflow can now describe its intended Lambda deployment settings, and the CLI can create a deployment plan without contacting AWS.

### Deployment settings

- `region`: AWS region where the new Lambda would be created.
- `roleArn`: IAM execution role the Lambda would assume.
- `runtime`: `nodejs22.x` by default, with `nodejs20.x` also supported.
- `architecture`: `arm64` by default, with `x86_64` also supported.
- `timeoutSeconds`: 30 by default, validated from 1 through 900.
- `memoryMb`: 128 by default, validated from 128 through 10,240.

In plain language, these settings describe what kind of AWS room the generated function needs, how powerful it is, how long it may run, and which permission badge it wears.

### Create-only intent

Every current plan has `action: create`. The planner does not propose overwriting an existing Lambda. Update behavior will require a separate explicit decision in a future checkpoint.

### Artifact integrity

The plan records the deployment ZIP's byte size and SHA-256 hash. The hash acts like a fingerprint: if any byte changes, the fingerprint changes. This allows a reviewer or deployment process to confirm that the approved ZIP is the one being deployed.

### No AWS contact

`plan-deployment` generates artifacts and prints `contactsAws: false`. It does not need AWS credentials, call AWS APIs, create functions, or inspect an account.

### Current boundary

The role ARN and region are validated structurally but not checked against an AWS account. The next AWS-facing checkpoint can use read-only API calls before any create operation.

## Checkpoint 18: Read-only AWS preflight

Status: complete

`preflight-deployment` performs three AWS checks without changing resources:

1. STS `GetCallerIdentity` confirms which AWS account and principal the credentials represent.
2. IAM `GetRole` confirms the configured Lambda execution role exists and returns the expected ARN.
3. Lambda `GetFunction` checks whether each proposed create-only function name is available.

### Strict name conflicts

If `GetFunction` finds an existing Lambda with the proposed name, preflight fails. The optimizer does not silently switch from create to update.

In plain language, the tool checks that the intended parking space is empty; it will not move or overwrite the car already there.

### Read-only guarantee

The preflight implementation uses no create, update, publish, invoke, or delete commands. Its output includes `contactsAws: true` and `readOnly: true` so AWS contact is explicit.

### Credential errors

Missing credentials, expired sessions, and denied permissions produce an `AWS preflight failed` error. They are not treated as successful checks or as proof that a role or name is available.

### Test isolation

Automated tests inject fake STS, IAM, and Lambda clients. The test suite never reads local AWS credentials or contacts an AWS account.

### Current boundary

Preflight does not deploy the ZIP. Creating a Lambda requires a separate explicit command and user approval in a later checkpoint.

## Checkpoint 19: Guarded create-only Lambda deployment

Status: complete

The `deploy` command can create one specifically approved Lambda function. Real AWS deployment was not attempted in this checkpoint; automated tests use injected fake clients.

### One function at a time

The user must supply `--function-name` matching an accepted fusion candidate. This prevents one approval from silently applying to several generated functions.

### Two-part approval

Deployment requires:

- `--approve-create`, which explicitly permits the AWS write.
- `--expected-zip-sha256`, copied from the reviewed deployment plan.

The optimizer regenerates and reads the ZIP immediately before deployment. It checks the actual hash against both the generated plan and the user's approved hash before any write API is called.

In plain language, the user approves both pressing the create button and the exact sealed package being uploaded.

### Final preflight

Strict read-only preflight runs again after hash verification and directly before creation. If credentials, role lookup, or function-name availability fail, `CreateFunction` is never called.

### AWS write behavior

The deployment path uses only Lambda `CreateFunction` with `Publish: true`, then waits for `FunctionActiveV2`. It does not use update or delete APIs. Existing names remain a hard failure through preflight.

### Active result

Success output includes the function ARN, published version, `Active` state, and deployed ZIP hash. The command does not report success merely because AWS accepted the initial request; it waits until Lambda reports readiness.

### Current boundary

The new Lambda is not yet invoked, benchmarked, connected to Step Functions, or automatically rolled back. Those operations require separate reviewed checkpoints.

## Checkpoint 20: Guarded post-deploy invocation

Status: complete

`invoke-test` can synchronously invoke one exact published Lambda version using an event loaded from a JSON file.

### Explicit invocation approval

The command requires `--approve-invoke`. Without it, no AWS read or invoke API is called. Invocation is treated as a potentially side-effecting operation even though it does not change Lambda configuration.

### Published-version pinning

The user supplies `--expected-version`. The optimizer first calls `GetFunction` with that qualifier and refuses to invoke if AWS does not return the exact version. It never invokes `$LATEST` implicitly.

In plain language, the test runs the exact sealed release, not whichever code happens to be newest.

### Payload handling

The command reads a JSON file, parses it locally, serializes it as UTF-8, and rejects payloads beyond Lambda's 6 MB synchronous request limit before contacting AWS.

### Response and logs

Lambda `Invoke` runs with `RequestResponse` and `LogType: Tail`. The optimizer decodes the JSON payload and base64 log tail. A `FunctionError` response becomes a failed command and includes the returned error payload.

### Current boundary

Invocation verifies one output but does not yet compare that output with execution of the original unfused handlers. Real invocation also requires valid AWS credentials and an already deployed function/version.

## Sandbox AWS setup and first successful preflight

Status: complete

The project was connected to a sandbox AWS account for read-only validation. Sensitive values are intentionally not recorded in this repository.

### Setup steps completed

1. Created a Lambda execution role that trusts `lambda.amazonaws.com`.
2. Attached the basic Lambda logging permission to the execution role.
3. Created a separate deployer IAM user instead of using root credentials.
4. Attached a least-privilege policy for identity checks, role lookup, Lambda lookup, create-only deployment, role passing, and invocation.
5. Created a CLI access key for the deployer user.
6. Installed AWS CLI v2 on Windows.
7. Configured a named local AWS profile.
8. Verified the profile with `aws sts get-caller-identity`.
9. Removed the downloaded access-key CSV from the Git repository folder after profile configuration.
10. Created a local ignored workflow containing the sandbox execution-role ARN.

### Credential handling decision

Access keys, secret keys, user IDs, account IDs, and account-specific ARNs must not be committed to the public repository or copied into this document. The AWS CLI stores credentials in the user's local profile files outside the repository.

### Successful live preflight

The real `preflight-deployment` command succeeded using the sandbox profile. It confirmed:

- The configured caller identity was valid.
- The Lambda execution role existed and matched the workflow.
- The proposed fused function name was available.
- The operation remained read-only.

No Lambda function or other AWS resource was created or modified during preflight.

### Next live action

The next AWS write is the guarded create-only deployment. It requires explicit approval of the exact planned function name and deterministic ZIP SHA-256 before `CreateFunction` can run.

## First successful sandbox Lambda deployment

Status: complete

After explicit human approval, the guarded `deploy` command created the first fused Lambda in the sandbox account.

The deployment:

- Selected one exact proposed function name.
- Approved one exact deterministic ZIP SHA-256.
- Reran strict preflight immediately before creation.
- Used Lambda `CreateFunction` with `Publish: true`.
- Published version 1.
- Waited until Lambda reported `Active`.
- Did not update, replace, invoke, or delete an existing resource.

Sensitive account identifiers and account-specific ARNs are intentionally omitted from this repository. The local account-specific workflow and generated ZIP remain ignored by Git.

The deployed function has not yet been invoked. Invocation requires separate explicit approval and uses the version-pinned `invoke-test` command.

## First successful sandbox invocation

Status: complete

After separate human approval, the version-pinned `invoke-test` command invoked published version 1 of the sandbox fused Lambda with the example event.

The live result confirmed:

- HTTP status code 200.
- AWS executed version 1 rather than `$LATEST`.
- The event passed through validate, charge, and receipt in order.
- The expected `charged` and `receiptSent` values were returned.
- Lambda tail logs were requested and decoded successfully.
- The logs reported cold-start initialization, execution duration, billed duration, and memory usage.

Request IDs and account-specific identifiers are intentionally not recorded. This single smoke test proves the generated ZIP can run in AWS Lambda; it is not yet a statistically meaningful benchmark or an output comparison against the original unfused AWS workflow.

## Checkpoint 21: Exact original-versus-fused output comparison

Status: complete

`compare-output` runs the original local handlers in workflow order and invokes one exact deployed Lambda version with the same JSON event.

### Original execution

The comparator loads every configured source handler inside the allowed source root and applies the existing output-to-event handoff. It uses a stable local comparison context and JSON-normalizes the final result.

### Exact comparison

The original and deployed outputs must be deeply equal after JSON normalization. No fields are ignored in this first version. If they differ, the command fails and reports the first JSON path with different values.

In plain language, both the original assembly line and combined worker receive the same job; their final packages must contain exactly the same information.

### AWS safety

The deployed side reuses guarded, approved, version-pinned invocation. The comparison cannot silently call `$LATEST`, and it requires `--approve-invoke`.

### Current boundary

Exact equality works for deterministic JSON outputs. Workflows that intentionally include timestamps, random IDs, or environment-specific values will need an explicitly reviewed normalization policy in a future checkpoint.

## Checkpoint 22: Observed Lambda performance benchmark

Status: complete

The `benchmark` command performs an explicitly approved number of immediate invocations against one exact published Lambda version and parses each Lambda `REPORT` log line.

### Measurements

For each sample, the benchmark records:

- Handler duration.
- Billed duration.
- Configured memory.
- Maximum memory used.
- Initialization duration when Lambda reports it.

The summary reports minimum, median, maximum, and average execution and billed durations. Initialization statistics include only samples where `Init Duration` appears.

### Honest classification

Immediate repeated invocations are labeled `observed-not-controlled-cold-warm`. Lambda may reuse or replace execution environments at its discretion. A sample with `Init Duration` is evidence of initialization, but the benchmark does not claim that every first sample is cold or every later sample is warm.

### Model comparison

The report includes the optimizer's estimated fused response time and the difference between that estimate and the observed median handler duration. These values measure different boundaries: the model includes configured platform overhead assumptions, while Lambda's `Duration` field measures handler execution. The difference must therefore be interpreted carefully.

### Current boundary

This checkpoint does not force cold starts, wait for environment expiry, create fresh versions, benchmark an unfused AWS workflow, or calculate statistically rigorous confidence intervals.

## First live observed benchmark

Status: complete

After explicit approval, five immediate invocations of published sandbox version 1 were measured.

Observed results:

- Five samples completed successfully.
- No sample included `Init Duration`, so none can be identified as an observed initialization sample.
- Handler duration ranged from 2.23 ms to 260.77 ms.
- Median handler duration was 59.97 ms.
- Average handler duration was 90.61 ms.
- Median billed duration was 60 ms.

The wide range demonstrates why a five-sample immediate run is only a smoke benchmark. Lambda scheduling, environment reuse, runtime activity, and measurement noise can affect individual calls.

The model's 265 ms fused estimate includes assumed cold-start and invocation overhead, while Lambda's `Duration` field measures handler execution. The observed median was therefore lower by 205.03 ms, but this is not evidence that the model is wrong; the two values measure different boundaries and no initialization duration appeared in these samples.

A meaningful optimization comparison still requires equivalent measurements for the original AWS workflow and a controlled method for collecting initialization-bearing and reused-environment samples.

## Original-function comparison planning

Status: preflight complete; deployment pending explicit approval

The project can now package every original workflow step as an independent standalone Lambda ZIP. Each ZIP keeps the source handler's dependencies bundled and exposes the standard `index.handler` entry point.

The real sandbox planning command generated three create-only original-function plans, verified the execution role, and confirmed all three proposed names were available. The detailed plan, hashes, account identifiers, and local paths were saved under ignored `generated/` storage rather than committed.

No original Lambda was created during this planning step. Creating the three comparison resources requires separate human approval of their exact names and ZIP hashes.

### Original-wrapper compatibility finding

The first controlled comparison attempt exposed a real packaging issue: a source handler that returned synchronously produced `null` when exported directly as an AWS Lambda handler, even though it worked locally and through the fused async mediator.

The original-function packager now wraps every source export in an async `index.handler`. This normalizes synchronous and Promise-returning source handlers for Lambda. Existing comparison resources were not updated or deleted; fresh create-only names with an explicit suffix were planned and preflighted for the corrected packages.

## First original-versus-fused sandbox comparison

Status: complete

After explicit approval, three corrected original comparison Lambdas were created as published version 1 and waited until `Active`. Five samples were then collected for each variant:

- Original variant: three version-pinned Lambda invocations in sequence for each sample.
- Fused variant: one version-pinned Lambda invocation for each sample.

Every sample produced exactly equivalent JSON output.

Observed median results:

- Original client-observed wall-clock time: 3040.24 ms.
- Fused client-observed wall-clock time: 990.85 ms.
- Median wall-clock saving: 2049.39 ms.
- Median wall-clock improvement: 67.41%.
- Original summed Lambda duration: 53.59 ms.
- Fused Lambda duration: 15.44 ms.
- Original summed billed duration: 55 ms.
- Fused billed duration: 16 ms.

One original-chain sample included initialization durations; no fused sample did. The detailed per-variant statistics are saved in ignored `generated/comparison.benchmark.json`.

### Interpretation limits

This is a client-sequential observed comparison, not a Step Functions benchmark. Network round trips from the local benchmark client dominate wall-clock time, especially because the original path makes three AWS API calls per sample and the fused path makes one. The result demonstrates the practical benefit of fewer remote invocations in this test setup, but it does not isolate Lambda execution, Step Functions orchestration, or controlled cold starts.

The original unfixed comparison resources remain untouched. Cleanup or deletion requires a separate explicit approval.

## Sandbox cost cleanup

Status: complete

Before pausing work, all project-created sandbox Lambda functions were deleted, including the fused function, the initial original comparison functions, and the corrected original comparison functions. Their matching CloudWatch log groups were also deleted.

Deletion was verified by checking that every exact Lambda name and log-group name no longer existed. The IAM user, local AWS profile, execution role, ignored deployment plans, generated ZIPs, and ignored benchmark statistics were retained so work can resume later without storing billable Lambda or log resources.

The temporary `lambda:DeleteFunction` and CloudWatch Logs cleanup permissions can now be removed from the deployer policy if desired.

## Step Functions completion phase

Status: implemented and locally validated; sandbox deployment requires separate reviewed plans and IAM role

### Recursive ASL support

The project now parses and validates Amazon States Language definitions containing Task, Choice, Pass, Wait, Succeed, Fail, Map, and Parallel states. It recursively inspects Map `Iterator`/`ItemProcessor` definitions and Parallel branches.

Safe fusion discovery is deliberately conservative. A chain is eligible only when each state is a direct Lambda Task ARN, transitions are one-to-one, and the Task has default data flow with no Retry, Catch, Parameters, ResultPath, InputPath, OutputPath, credentials, or other behavior-changing fields. Unsupported future state types are reported rather than discarded.

### Rewriting

Reviewed rewrite files identify an exact nested path, exact ordered state list, and fused Lambda ARN. The rewriter clones the original definition, replaces only currently safe candidates, preserves the final successor or End behavior, validates the result, and emits canonical source/optimized SHA-256 hashes.

### Safe deployment lifecycle

The Step Functions lifecycle always creates a separate STANDARD state machine. Creation publishes an immutable version and creates an alias routing 100% to that version. The original state machine is never updated. Deployment requires an exact approved definition hash and create-only name preflight.

### Benchmark and cost comparison

Original and optimized aliases can be executed five times by default with identical input. Outputs must match exactly. Reports summarize duration and estimate Standard Workflow transition cost from explicit original/optimized transition counts. The cost calculation is an estimate based on a supplied/default price per 1,000 transitions, not an AWS invoice.

### Rollback and cleanup

State-machine cleanup can delete only the alias and state-machine ARNs recorded in an exact manifest after hash and approval checks. Lambda cleanup can delete only exact names and hashes listed in a saved manifest. Automatic wildcard deletion is not implemented.

### Remaining sandbox setup

Real Step Functions deployment needs a distinct execution role that trusts `states.amazonaws.com` and can invoke the required Lambda functions. The deployer identity needs read/create/version/alias/start/describe/delete permissions scoped to optimizer-created sandbox state machines. Exact plans must be reviewed before writes.

## AWS-hosted optimizer MVP

Status: implemented locally and packaged; AWS integration waits for the parallel resource handoff

The hosted MVP adds:

- An HTTP API Lambda for job submission, status, approval, and rejection.
- S3 storage for workflow and plan JSON.
- DynamoDB job state persistence.
- A management Step Functions workflow with callback-token approval.
- A worker Lambda for analysis and job-state transitions.
- An importable CloudFormation template that references manually created bucket, table, and roles.
- Deterministic hosted Lambda ZIP packages.

The management workflow currently implements hosted submission, analysis, plan persistence, approval/rejection, completion, and failure status. The existing guarded CLI contains the full generation, AWS deployment, benchmark, Step Functions rewrite, rollback, and cleanup capabilities. Moving every one of those resource-changing phases into hosted workers is intentionally separated from this sandbox MVP because it requires broader hosted-role permissions and stronger production approval/audit controls.

The exact parallel AWS Console setup and non-secret handoff values are documented in `AWS_HOSTED_MVP_SETUP.md`.

## First live AWS-hosted optimizer deployment

Status: complete and retained for demonstration

The hosted MVP was deployed successfully in the sandbox account using imported private/versioned S3 storage, an on-demand DynamoDB jobs table, existing Lambda and Step Functions execution roles, two hosted Node.js 22 arm64 Lambdas, one STANDARD management state machine, and one HTTP API.

Live verification covered:

- Public health endpoint.
- Unauthorized job access returning HTTP 401.
- Authorized workflow submission.
- Workflow and plan persistence in encrypted/versioned S3 objects.
- Job persistence in DynamoDB.
- Management workflow reaching callback-token approval.
- Approval resuming execution to `COMPLETED`.
- Rejection resuming execution to `REJECTED`.
- CloudWatch Lambda log groups and successful Step Functions execution history.

### Security issue found and fixed during live testing

The first live job status response exposed the internal Step Functions callback task token. The API was immediately hardened before final verification:

- Callback tokens are redacted from every public job response.
- All non-health routes require a generated shared API secret in the `x-fusion-api-key` header.
- The API secret is a CloudFormation `NoEcho` parameter and remains in ignored local storage for the sandbox demo.
- Stored tokens are marked consumed after approval/rejection.
- Lambda deployment packages use exact S3 object version IDs so stack updates cannot silently reuse stale code.

After redeployment, unauthorized access was rejected, authorized approve/reject flows completed, and no public response contained a callback token.

## Hosted web dashboard

Status: deployed and live

The HTTP API root now serves a responsive single-page dashboard. It supports workflow submission, job lookup and polling, fusion-plan metrics, approval/rejection, report retrieval, and deletion of per-job S3 artifacts through the protected API.

The dashboard itself is public static HTML, while every data-changing or job-reading route requires the shared sandbox API secret. The secret is entered by the user and stored only in browser local storage. This is suitable for a sandbox demonstration but should be replaced with Cognito/JWT or IAM authentication for production.

Live verification confirmed the HTML page, protected plan endpoint, and cleanup endpoint. The hosted CloudFormation stack remained `UPDATE_COMPLETE`, both Lambdas remained Active, and callback tokens stayed private.

### Hosted approval-driven fused deployment

The hosted approval path was extended and verified in AWS. Each approved job uses the reviewed deterministic fused ZIP stored in versioned private S3, verifies its SHA-256, creates a fresh `lambda-fusion-job-<job-id>` Lambda, publishes a version, waits until Active, and stores the function name, ARN, version, and artifact hash in DynamoDB. The dashboard displays these fields.

Dashboard cleanup deletes only the stored job-specific Lambda name, its CloudWatch log group, and the job's S3 workflow/plan/report objects. The three original demonstration Lambdas remain read-only and untouched. A live approve/deploy/cleanup test completed successfully.

### Hosted management dashboard upgrade

The dashboard now includes protected Lambda inventory, recent-job history, a visual ordered workflow builder, synchronized JSON editing, job detail navigation, candidate metrics, approval/rejection, deployment details, report viewing, and exact cleanup. The inventory excludes the hosted API/worker functions and displays runtime, architecture, memory, timeout, and ARN metadata.

Because the hosted MVP uses one reviewed prebuilt fused ZIP, deployment is allowlisted to the three demonstrated original functions in order. Arbitrary workflows remain analyzable, but incompatible plans are refused at deployment. Live verification confirmed inventory, job listing, builder-compatible submission, deployment report persistence, job-specific Lambda creation, cleanup, and preservation of original Lambdas.

### Hosted MVP boundary

The hosted management workflow provides submit, analyze, persist, approve/reject, complete, and fail orchestration. Existing guarded CLI modules remain the full deployment, benchmark, rollback, and cleanup engine. Directly moving all resource-changing optimizer phases into hosted workers remains production hardening because it requires broader hosted-role permissions, stronger identity-based approval, and detailed audit controls.

## First real Step Functions original-versus-optimized benchmark

Status: complete

The sandbox test created four reviewed Lambda version-2 resources, then created two separate STANDARD state machines. Each state machine published version 1 and exposed a `TEST` alias:

- Original state machine: three version-pinned Lambda Task states.
- Optimized state machine: one version-pinned fused Lambda Task state.

Five executions per alias completed with exactly equivalent outputs.

Observed Step Functions execution results:

- Original median duration: 550 ms.
- Optimized median duration: 207 ms.
- Median saving: 343 ms.
- Median improvement: 62.36%.
- Original estimated transitions per execution: 3.
- Optimized estimated transitions per execution: 1.
- Estimated Standard Workflow transition cost per 1,000 executions: $0.075 original versus $0.025 optimized, a $0.05 estimate saving.

The detailed sandbox report is stored in ignored `generated/step-functions.state-machine-benchmark.json`. Cost values are estimates based on the configured transition-price assumption, not billing records.

### Version correction during deployment

Recreated Lambda names received published version 2 rather than version 1. The deployment correctly stopped before creating state machines with stale ARNs, regenerated both definitions with version-2 Lambda ARNs, produced new definition hashes, requested renewed approval, and only then created the state machines.

### Manifest-only cleanup

The selected cleanup safeguard was exact manifest membership, not resource tags. State-machine creation therefore avoids requiring `states:TagResource`. Cleanup deleted the two exact alias/state-machine ARN pairs from their manifests and the four exact Lambda names from the Lambda manifest. Matching CloudWatch log groups were also deleted. Final read-only verification confirmed no project Lambda or Step Functions resources remained.

## First successful live output-equivalence check

Status: complete

After explicit approval, the same example event was processed by:

1. The original local validate, charge, and receipt handlers.
2. Published version 1 of the deployed fused Lambda.

The JSON-normalized outputs were exactly equal. Both contained the same order identifier, execution trace, charge result, and receipt result.

This verifies functional equivalence for the tested event. It does not prove equivalence for every possible input, error path, external service response, or nondeterministic behavior. Broader confidence requires a representative test-event suite.

## Technical decisions

### Use YAML for workflow input

YAML is readable and convenient for describing structured workflows. The `yaml` package will convert YAML text into JavaScript data.

### Validate input with Zod

Untrusted parsed data must pass the Zod workflow schema before downstream components use it.

### Keep parsing and graph validation separate

Parsing answers, "Can this file be read and does it have the expected fields?"

Graph validation answers, "Do these steps form a valid dependency structure?"

Keeping those responsibilities separate makes errors easier to understand and each module easier to test.

### Use TypeScript 5.9

The project initially installed TypeScript 7.0.2. It was changed to the stable 5.9 line because the current `ts-jest` version does not support the TypeScript 7 compiler API.

### Work in human-reviewed checkpoints

Implementation is divided into small checkpoints. After each checkpoint:

1. Explain the concept and decisions.
2. Show what changed.
3. Run focused tests and type checking.
4. Update this document.
5. Wait for approval before starting the next checkpoint.

## Checkpoint plan

1. **Workflow schema** — complete.
2. **YAML file parsing** — complete.
3. **Dependency graph construction** — complete.
4. **Graph validation** — complete.
5. **Fusion-chain detection** — complete.
6. **CLI integration** — complete.
7. **Examples and end-to-end tests** — complete.
8. **Workflow timing measurements** — complete.
9. **Response-time estimation** — complete.
10. **Fusion scoring** — complete.
11. **Fusion planning** — complete.
12. **Source-generation contract** — complete.
13. **Fused handler generation** — complete.
14. **Portable source-file packaging** — complete.
15. **Dependency bundling** — complete.
16. **Deployment ZIP** — complete.
17. **AWS deployment contract** — complete.
18. **AWS preflight** — complete.
19. **Create Lambda** — complete; implemented and fake-client tested, not run against AWS.
20. **Post-deploy invocation** — complete; implemented and fake-client tested.
21. **Output comparison** — complete.
22. **Observed performance benchmark** — complete.
23. **Controlled comparison** — next; benchmark original AWS workflow and fused Lambda under equivalent conditions.

## Glossary

### AWS Lambda

A cloud service that runs a function when requested without requiring the user to manage a server.

### Workflow

A group of steps describing which functions run and the order in which they run.

### Dependency

A rule that one step must finish before another step can start.

### Dependency graph

A map of workflow steps and their dependency connections. Each step is a node, and each dependency is an edge.

### Node

One item in a graph. A node represents one workflow step in this project.

### Edge

A connection between two graph nodes. An edge represents a dependency in this project.

### Cycle

A dependency path that eventually returns to a step already on the same path. Cycles make execution impossible because the involved steps wait for one another.

### Depth-first search

A graph-walking method that follows one path as far as possible before returning to try another path.

### Fusion

Combining multiple Lambda functions into one function to potentially reduce call overhead, latency, and cost.

### Fusion group

A sequence of workflow steps selected to become one fused function.

### Maximal chain

A chain extended as far as the current safety rules allow. Adding the next step would cross a branch, merge, condition, or endpoint.

### Parser

Code that reads text in a particular format and converts it into data the application can process.

### Promise

A JavaScript object representing work that will finish later. Code can use `await` to pause that operation until the result is available.

### Runtime validation

Checking actual input while the program is running rather than only checking source code during development.

### TypeScript type

A development-time description of what kind of value the code expects. Types help catch mistakes before running the program.

### CLI

Command-line interface. It lets a user operate the program by entering commands in a terminal.

### Exit code

A number a process returns when it finishes. Zero normally means success, while a non-zero value means failure.

### End-to-end test

A test that exercises the complete implemented flow from input to final output instead of testing one component in isolation.
