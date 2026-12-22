import { createHash } from "node:crypto";

export interface StateMachineDefinition {
  readonly StartAt: string;
  readonly States: Record<string, AslState>;
  readonly Comment?: string;
  readonly TimeoutSeconds?: number;
  readonly Version?: string;
  readonly QueryLanguage?: string;
}

export type AslState = Record<string, unknown> & {
  readonly Type: string;
  readonly Next?: string;
  readonly End?: boolean;
};

export interface AslFusionCandidate {
  readonly path: string;
  readonly states: readonly string[];
  readonly lambdaResources: readonly string[];
  readonly reason: string;
}

export interface AslAnalysis {
  readonly supportedStateCount: number;
  readonly unsupportedStates: readonly { path: string; type: string }[];
  readonly fusionCandidates: readonly AslFusionCandidate[];
}

export interface AslFusionRewrite {
  readonly path: string;
  readonly states: readonly string[];
  readonly fusedLambdaArn: string;
}

export class StepFunctionsDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepFunctionsDefinitionError";
  }
}

const SUPPORTED_TYPES = new Set([
  "Task",
  "Choice",
  "Pass",
  "Succeed",
  "Fail",
  "Wait",
  "Map",
  "Parallel",
]);

const SAFE_TASK_KEYS = new Set(["Type", "Resource", "Next", "End", "Comment"]);

export function parseStateMachineDefinition(value: unknown): StateMachineDefinition {
  if (!isRecord(value) || typeof value.StartAt !== "string" || !isRecord(value.States)) {
    throw new StepFunctionsDefinitionError(
      "State machine definition must contain StartAt and States",
    );
  }
  validateStateMap(value.States, value.StartAt, "$", new Set());
  return value as StateMachineDefinition;
}

export function analyzeStateMachine(
  definition: StateMachineDefinition,
): AslAnalysis {
  const candidates: AslFusionCandidate[] = [];
  const unsupportedStates: Array<{ path: string; type: string }> = [];
  let supportedStateCount = 0;

  const visitMap = (states: Record<string, AslState>, path: string): void => {
    supportedStateCount += Object.keys(states).length;
    for (const [name, state] of Object.entries(states)) {
      const statePath = `${path}.States.${name}`;
      if (!SUPPORTED_TYPES.has(state.Type)) {
        unsupportedStates.push({ path: statePath, type: state.Type });
      }
      if (state.Type === "Map") {
        for (const [key, nested] of getMapNestedDefinitions(state)) {
          visitMap(nested.States, `${statePath}.${key}`);
        }
      }
      if (state.Type === "Parallel" && Array.isArray(state.Branches)) {
        state.Branches.forEach((branch, index) => {
          if (isStateMachineDefinition(branch)) {
            visitMap(branch.States, `${statePath}.Branches[${index}]`);
          }
        });
      }
    }
    candidates.push(...findCandidates(states, path));
  };

  visitMap(definition.States, "$" );
  return { supportedStateCount, unsupportedStates, fusionCandidates: candidates };
}

export function rewriteStateMachine(
  definition: StateMachineDefinition,
  rewrites: readonly AslFusionRewrite[],
): StateMachineDefinition {
  const clone = structuredClone(definition);
  for (const rewrite of rewrites) {
    const states = findStateMap(clone, rewrite.path);
    applyRewrite(states, rewrite);
  }
  parseStateMachineDefinition(clone);
  return clone;
}

export function canonicalDefinitionHash(definition: StateMachineDefinition): string {
  return createHash("sha256").update(stableStringify(definition)).digest("hex");
}

function findCandidates(
  states: Record<string, AslState>,
  path: string,
): AslFusionCandidate[] {
  const incoming = new Map<string, number>(Object.keys(states).map((name) => [name, 0]));
  for (const state of Object.values(states)) {
    if (typeof state.Next === "string" && incoming.has(state.Next)) {
      incoming.set(state.Next, (incoming.get(state.Next) ?? 0) + 1);
    }
    if (state.Type === "Choice" && Array.isArray(state.Choices)) {
      for (const choice of state.Choices) {
        if (isRecord(choice) && typeof choice.Next === "string" && incoming.has(choice.Next)) {
          incoming.set(choice.Next, (incoming.get(choice.Next) ?? 0) + 1);
        }
      }
      if (typeof state.Default === "string" && incoming.has(state.Default)) {
        incoming.set(state.Default, (incoming.get(state.Default) ?? 0) + 1);
      }
    }
  }

  const assigned = new Set<string>();
  const candidates: AslFusionCandidate[] = [];
  for (const name of Object.keys(states)) {
    if (assigned.has(name) || (incoming.get(name) ?? 0) > 1) continue;
    const chain: string[] = [];
    const resources: string[] = [];
    let currentName: string | undefined = name;
    while (currentName !== undefined) {
      const state: AslState | undefined = states[currentName];
      if (state === undefined || !isSafeLambdaTask(state) || assigned.has(currentName)) break;
      chain.push(currentName);
      resources.push(state.Resource as string);
      const next: unknown = state.Next;
      if (typeof next !== "string" || (incoming.get(next) ?? 0) !== 1) break;
      currentName = next;
    }
    if (chain.length >= 2) {
      chain.forEach((stateName) => assigned.add(stateName));
      candidates.push({
        path,
        states: chain,
        lambdaResources: resources,
        reason: "Consecutive Lambda Task states with default data flow and no retries, catches, or transformations.",
      });
    }
  }
  return candidates;
}

function isSafeLambdaTask(state: AslState): boolean {
  return state.Type === "Task"
    && typeof state.Resource === "string"
    && isLambdaResource(state.Resource)
    && Object.keys(state).every((key) => SAFE_TASK_KEYS.has(key));
}

function isLambdaResource(resource: string): boolean {
  return /^arn:(?:aws|aws-us-gov|aws-cn):lambda:[^:]+:\d{12}:function:[^:]+(?::[^:]+)?$/.test(resource);
}

function applyRewrite(
  states: Record<string, AslState>,
  rewrite: AslFusionRewrite,
): void {
  if (rewrite.states.length < 2) {
    throw new StepFunctionsDefinitionError("A fusion rewrite requires at least two states");
  }
  const [firstName] = rewrite.states;
  const lastName = rewrite.states.at(-1)!;
  const first = states[firstName!];
  const last = states[lastName];
  if (first === undefined || last === undefined) {
    throw new StepFunctionsDefinitionError(`Rewrite references missing states at ${rewrite.path}`);
  }
  const actual = findCandidates(states, rewrite.path).find((candidate) =>
    candidate.states.length === rewrite.states.length
    && candidate.states.every((name, index) => name === rewrite.states[index]),
  );
  if (actual === undefined) {
    throw new StepFunctionsDefinitionError(
      `Rewrite is not a currently safe fusion candidate: ${rewrite.states.join(" -> ")}`,
    );
  }
  states[firstName!] = {
    Type: "Task",
    Resource: rewrite.fusedLambdaArn,
    ...(typeof last.Next === "string" ? { Next: last.Next } : { End: true }),
    Comment: `Fused by aws-lambda-fusion-optimizer: ${rewrite.states.join(" -> ")}`,
  };
  for (const stateName of rewrite.states.slice(1)) delete states[stateName];
}

function findStateMap(
  definition: StateMachineDefinition,
  path: string,
): Record<string, AslState> {
  if (path === "$") return definition.States;
  let current: unknown = definition;
  const tokens = path.replace(/^\$\.?/, "").match(/[^.\[\]]+|\d+/g) ?? [];
  for (const token of tokens) {
    if (Array.isArray(current)) current = current[Number(token)];
    else if (isRecord(current)) current = current[token];
    else current = undefined;
  }
  if (!isStateMachineDefinition(current)) {
    throw new StepFunctionsDefinitionError(`Cannot resolve nested state map: ${path}`);
  }
  return current.States;
}

function validateStateMap(
  statesValue: Record<string, unknown>,
  startAt: string,
  path: string,
  _stack: Set<string>,
): void {
  if (!(startAt in statesValue)) {
    throw new StepFunctionsDefinitionError(`${path}.StartAt references missing state "${startAt}"`);
  }
  const states = statesValue as Record<string, AslState>;
  for (const [name, state] of Object.entries(states)) {
    if (!isRecord(state) || typeof state.Type !== "string") {
      throw new StepFunctionsDefinitionError(`${path}.States.${name} is invalid`);
    }
    if (typeof state.Next === "string" && !(state.Next in states)) {
      throw new StepFunctionsDefinitionError(`${path}.States.${name}.Next references missing state "${state.Next}"`);
    }
    if (state.Type === "Choice") {
      if (!Array.isArray(state.Choices) || state.Choices.length === 0) {
        throw new StepFunctionsDefinitionError(
          `${path}.States.${name}.Choices must be a non-empty array`,
        );
      }
      for (const [choiceIndex, choice] of state.Choices.entries()) {
        if (!isRecord(choice) || typeof choice.Next !== "string") {
          throw new StepFunctionsDefinitionError(
            `${path}.States.${name}.Choices[${choiceIndex}] is invalid`,
          );
        }
        if (!(choice.Next in states)) {
          throw new StepFunctionsDefinitionError(
            `${path}.States.${name}.Choices[${choiceIndex}].Next references missing state "${choice.Next}"`,
          );
        }
      }
      if (typeof state.Default === "string" && !(state.Default in states)) {
        throw new StepFunctionsDefinitionError(
          `${path}.States.${name}.Default references missing state "${state.Default}"`,
        );
      }
    }
    if (state.Type === "Map") {
      for (const [key, nested] of getMapNestedDefinitions(state)) {
        validateStateMap(nested.States, nested.StartAt, `${path}.States.${name}.${key}`, _stack);
      }
    }
    if (state.Type === "Parallel" && Array.isArray(state.Branches)) {
      state.Branches.forEach((branch, index) => {
        if (!isStateMachineDefinition(branch)) {
          throw new StepFunctionsDefinitionError(`${path}.States.${name}.Branches[${index}] is invalid`);
        }
        validateStateMap(branch.States, branch.StartAt, `${path}.States.${name}.Branches[${index}]`, _stack);
      });
    }
  }
}

function getMapNestedDefinitions(
  state: AslState,
): Array<[string, StateMachineDefinition]> {
  const result: Array<[string, StateMachineDefinition]> = [];
  if (isStateMachineDefinition(state.Iterator)) result.push(["Iterator", state.Iterator]);
  if (isStateMachineDefinition(state.ItemProcessor)) result.push(["ItemProcessor", state.ItemProcessor]);
  return result;
}

function isStateMachineDefinition(value: unknown): value is StateMachineDefinition {
  return isRecord(value) && typeof value.StartAt === "string" && isRecord(value.States);
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}
