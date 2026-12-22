# Architecture

## Local optimizer pipeline

```mermaid
flowchart LR
    A[Workflow YAML or ASL JSON] --> B[Parser and Schema Validation]
    B --> C[Dependency Graph]
    C --> D[Structural Validation]
    D --> E[Fusion Candidate Engine]
    E --> F[Latency and Improvement Model]
    F --> G[Fusion Plan]
    G --> H[Code Generator]
    H --> I[esbuild Dependency Bundles]
    I --> J[Deterministic Lambda ZIP]
    J --> K[Preflight and Human Approval]
    K --> L[Versioned AWS Deployment]
    L --> M[Output Comparison and Benchmark]
    M --> N[Manifest Cleanup]
```

## AWS-hosted MVP

```mermaid
flowchart TD
    U[Browser Dashboard or API Client] -->|HTTP API| A[API Gateway]
    A --> B[Hosted API Lambda]
    B --> C[(DynamoDB Jobs)]
    B --> D[(Private Versioned S3)]
    B --> E[Management Step Functions]
    E --> F[Hosted Worker Lambda]
    F --> C
    F --> D
    E -->|Callback token| B
    U -->|Approve or Reject| B
    B -->|SendTaskSuccess| E
    E --> G[Completed or Rejected Job]
```

## Step Functions optimization lifecycle

```mermaid
sequenceDiagram
    participant User
    participant CLI
    participant AWS as AWS APIs
    participant Original as Original State Machine
    participant Optimized as Optimized State Machine

    User->>CLI: Import/analyze ASL
    CLI-->>User: Candidates + canonical hash
    User->>CLI: Approve exact rewrite/hash
    CLI->>AWS: Create separate optimized state machine
    AWS-->>CLI: Version ARN + TEST alias
    User->>CLI: Approve benchmark
    loop Five samples
        CLI->>Original: Execute identical input
        Original-->>CLI: Output + timing
        CLI->>Optimized: Execute identical input
        Optimized-->>CLI: Output + timing
    end
    CLI-->>User: Equality + performance/cost report
    User->>CLI: Approve cleanup
    CLI->>AWS: Delete exact manifest resources
```

## Trust boundaries

```mermaid
flowchart LR
    subgraph Browser
      UI[Dashboard]
      Secret[Sandbox API secret]
    end
    subgraph PublicEdge[Public AWS Edge]
      APIGW[API Gateway]
    end
    subgraph PrivateAccount[AWS Account]
      API[API Lambda]
      Worker[Worker Lambda]
      SFN[Optimizer Step Functions]
      DB[(DynamoDB)]
      S3[(Private S3)]
      Logs[CloudWatch Logs]
    end
    UI --> APIGW
    Secret --> APIGW
    APIGW --> API
    API --> DB
    API --> S3
    API --> SFN
    SFN --> Worker
    Worker --> DB
    Worker --> S3
    API --> Logs
    Worker --> Logs
```

## Component responsibilities

| Component | Responsibility |
|---|---|
| Parser | Convert YAML/JSON into validated workflow data |
| Graph | Store dependencies and dependents; detect invalid cycles/references |
| Optimizer | Find conservative one-to-one sequential chains |
| Model | Estimate before/after response time and percentage improvement |
| Generator | Create mediator handlers and manifests |
| Packager | Bundle dependencies and create deterministic ZIPs |
| Lambda deployer | Plan, preflight, create, invoke, compare, and clean Lambda resources |
| Step Functions engine | Recursively analyze/rewrite ASL including Map and Parallel branches |
| State-machine deployer | Create separate versions/aliases, benchmark, and exact-manifest cleanup |
| Hosted API | Submit jobs, expose status/plan/report, approve/reject, clean artifacts |
| Hosted worker | Analyze workflows and update persistent job states |
| Hosted orchestrator | Coordinate analysis and human approval callback |

## Design decisions

1. **Conservative rewrites:** preservation of behavior is more important than maximizing the number of fused functions.
2. **Create-only defaults:** existing Lambda functions and state machines are not overwritten silently.
3. **Immutable references:** published versions and aliases are preferred over `$LATEST`.
4. **Integrity-bound approval:** ZIP and ASL SHA-256 hashes bind reviews to exact artifacts.
5. **Exact cleanup:** cleanup accepts saved names/ARNs from manifests, never wildcard discovery.
6. **Hosted separation:** analysis/approval is hosted with narrow permissions; broad deployment remains guarded and explicit.
