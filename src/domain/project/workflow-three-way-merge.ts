import { objectValueSchema } from '@domain/schema/object-value-schema';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import type {
  WorkflowAuthoringPayload,
  WorkflowMergeConflict,
  WorkflowMergeConflictKind,
  WorkflowMergeDecision,
  WorkflowMergeEntityType,
  WorkflowMergeInput,
  WorkflowMergeResult,
  WorkflowMergeValue,
} from '@domain/project/workflow-merge.types';
import { validateWorkflowMergePayload } from '@domain/project/workflow-merge-validation';
import type { JsonValue } from '@shared/types/json-value';

interface SideValue {
  present: boolean;
  value?: JsonValue;
}

interface MergeContext {
  autoMergedChangeCount: number;
  conflicts: WorkflowMergeConflict[];
  decisions: Readonly<Record<string, WorkflowMergeDecision>>;
}

interface ConflictDescriptor {
  entityId: string;
  entityType: WorkflowMergeEntityType;
  kind: WorkflowMergeConflictKind;
  path: string;
}

const absent = (): SideValue => ({ present: false });
const present = (value: JsonValue): SideValue => ({ present: true, value });

function cloneJson<T extends JsonValue>(value: T): T {
  return structuredClone(value);
}

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`)
    .join(',')}}`;
}

function equal(left: SideValue, right: SideValue) {
  if (left.present !== right.present) return false;
  return !left.present || canonicalJson(left.value!) === canonicalJson(right.value!);
}

function pointerPart(value: string) {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

function conflictId(descriptor: ConflictDescriptor) {
  return [descriptor.entityType, descriptor.entityId, descriptor.kind, descriptor.path]
    .map(encodeURIComponent)
    .join(':');
}

function snapshot(value: SideValue): WorkflowMergeValue {
  return value.present ? { present: true, value: cloneJson(value.value!) } : { present: false };
}

function defaultConflictValue(local: SideValue, remote: SideValue) {
  if (local.present) return present(cloneJson(local.value!));
  if (remote.present) return present(cloneJson(remote.value!));
  return absent();
}

function conflict(
  context: MergeContext,
  descriptor: ConflictDescriptor,
  base: SideValue,
  local: SideValue,
  remote: SideValue,
): SideValue {
  const id = conflictId(descriptor);
  const decision = context.decisions[id];
  context.conflicts.push({
    ...descriptor,
    id,
    base: snapshot(base),
    local: snapshot(local),
    remote: snapshot(remote),
    resolution: decision?.resolution ?? null,
  });
  if (!decision) return defaultConflictValue(local, remote);
  if (decision.resolution === 'local')
    return local.present ? present(cloneJson(local.value!)) : absent();
  if (decision.resolution === 'remote') {
    return remote.present ? present(cloneJson(remote.value!)) : absent();
  }
  return present(cloneJson(decision.value));
}

function isObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function mergeValue(
  context: MergeContext,
  descriptor: ConflictDescriptor,
  base: SideValue,
  local: SideValue,
  remote: SideValue,
): SideValue {
  if (equal(local, remote)) return local.present ? present(cloneJson(local.value!)) : absent();
  if (equal(local, base)) {
    context.autoMergedChangeCount += 1;
    return remote.present ? present(cloneJson(remote.value!)) : absent();
  }
  if (equal(remote, base)) {
    context.autoMergedChangeCount += 1;
    return local.present ? present(cloneJson(local.value!)) : absent();
  }
  if (
    base.present &&
    local.present &&
    remote.present &&
    isObject(base.value!) &&
    isObject(local.value!) &&
    isObject(remote.value!)
  ) {
    const merged: { [key: string]: JsonValue } = {};
    const keys = new Set([
      ...Object.keys(base.value),
      ...Object.keys(local.value),
      ...Object.keys(remote.value),
    ]);
    for (const key of [...keys].sort()) {
      const next = mergeValue(
        context,
        { ...descriptor, path: `${descriptor.path}/${pointerPart(key)}` },
        Object.hasOwn(base.value, key) ? present(base.value[key]!) : absent(),
        Object.hasOwn(local.value, key) ? present(local.value[key]!) : absent(),
        Object.hasOwn(remote.value, key) ? present(remote.value[key]!) : absent(),
      );
      if (next.present) merged[key] = next.value!;
    }
    return present(merged);
  }
  return conflict(context, descriptor, base, local, remote);
}

function entityMap(value: JsonValue, label: string) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array.`);
  const result = new Map<string, { [key: string]: JsonValue }>();
  for (const item of value) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id) {
      throw new TypeError(`${label} contains an entity without a valid ID.`);
    }
    if (result.has(item.id)) throw new TypeError(`${label} contains duplicate ID '${item.id}'.`);
    result.set(item.id, item);
  }
  return result;
}

function mergeEntities(
  context: MergeContext,
  entityType: Extract<WorkflowMergeEntityType, 'edge' | 'node'>,
  baseValue: JsonValue,
  localValue: JsonValue,
  remoteValue: JsonValue,
) {
  const base = entityMap(baseValue, `Base ${entityType}s`);
  const local = entityMap(localValue, `Local ${entityType}s`);
  const remote = entityMap(remoteValue, `Remote ${entityType}s`);
  const ids = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);
  const merged: { [key: string]: JsonValue }[] = [];
  for (const id of [...ids].sort()) {
    const baseSide = base.has(id) ? present(base.get(id)!) : absent();
    const localSide = local.has(id) ? present(local.get(id)!) : absent();
    const remoteSide = remote.has(id) ? present(remote.get(id)!) : absent();
    const descriptor: ConflictDescriptor = {
      entityId: id,
      entityType,
      kind: 'both-modified',
      path: `/editorGraph/${entityType}s/${pointerPart(id)}`,
    };
    let result: SideValue;
    if (
      !baseSide.present &&
      localSide.present &&
      remoteSide.present &&
      !equal(localSide, remoteSide)
    ) {
      result = conflict(
        context,
        { ...descriptor, kind: 'id-collision' },
        baseSide,
        localSide,
        remoteSide,
      );
    } else if (
      baseSide.present &&
      localSide.present !== remoteSide.present &&
      !equal(localSide.present ? localSide : remoteSide, baseSide)
    ) {
      result = conflict(
        context,
        { ...descriptor, kind: 'delete-vs-modify' },
        baseSide,
        localSide,
        remoteSide,
      );
    } else {
      result = mergeValue(context, descriptor, baseSide, localSide, remoteSide);
    }
    if (result.present) {
      if (!isObject(result.value!)) throw new TypeError(`Merged ${entityType} '${id}' is invalid.`);
      merged.push(result.value);
    }
  }
  return merged;
}

function parsePayload(payload: WorkflowAuthoringPayload): WorkflowAuthoringPayload {
  const editorGraph = workflowDocumentSchema.parse(structuredClone(payload.editorGraph));
  const inputSchema = objectValueSchema.parse(structuredClone(payload.inputSchema));
  return {
    editorGraph: editorGraph as unknown as WorkflowAuthoringPayload['editorGraph'],
    inputSchema: inputSchema as WorkflowAuthoringPayload['inputSchema'],
  };
}

function unbasedMerge(
  local: WorkflowAuthoringPayload,
  remote: WorkflowAuthoringPayload,
  decisions: Readonly<Record<string, WorkflowMergeDecision>>,
): WorkflowMergeResult {
  const context: MergeContext = { autoMergedChangeCount: 0, conflicts: [], decisions };
  const base = absent();
  const localSide = present(local as unknown as JsonValue);
  const remoteSide = present(remote as unknown as JsonValue);
  const selected = equal(localSide, remoteSide)
    ? localSide
    : conflict(
        context,
        { entityId: 'workflow', entityType: 'workflow', kind: 'unbased', path: '/' },
        base,
        localSide,
        remoteSide,
      );
  const payload = parsePayload(selected.value as unknown as WorkflowAuthoringPayload);
  return finish(context, payload);
}

function finish(
  context: MergeContext,
  payload: WorkflowAuthoringPayload,
  integritySources?: {
    base: WorkflowAuthoringPayload;
    local: WorkflowAuthoringPayload;
    remote: WorkflowAuthoringPayload;
  },
): WorkflowMergeResult {
  let resultPayload = payload;
  let diagnostics = validateWorkflowMergePayload(resultPayload);
  if (diagnostics.length > 0 && integritySources) {
    const descriptor: ConflictDescriptor = {
      entityId: 'workflow',
      entityType: 'workflow',
      kind: 'integrity',
      path: '/',
    };
    const id = conflictId(descriptor);
    const decision = context.decisions[id];
    context.conflicts.push({
      ...descriptor,
      id,
      base: snapshot(present(integritySources.base as unknown as JsonValue)),
      local: snapshot(present(integritySources.local as unknown as JsonValue)),
      remote: snapshot(present(integritySources.remote as unknown as JsonValue)),
      resolution: decision?.resolution ?? null,
    });
    if (decision) {
      const selected =
        decision.resolution === 'local'
          ? integritySources.local
          : decision.resolution === 'remote'
            ? integritySources.remote
            : (decision.value as unknown as WorkflowAuthoringPayload);
      resultPayload = parsePayload(selected);
      diagnostics = validateWorkflowMergePayload(resultPayload);
    }
  }
  const unresolvedConflictCount = context.conflicts.filter(
    (item) => item.resolution === null,
  ).length;
  return {
    autoMergedChangeCount: context.autoMergedChangeCount,
    conflicts: context.conflicts,
    decisions: { ...context.decisions },
    diagnostics,
    payload: resultPayload,
    ready: unresolvedConflictCount === 0 && diagnostics.length === 0,
    unresolvedConflictCount,
    valid: diagnostics.length === 0,
  };
}

export function mergeWorkflowAuthoringPayloads(input: WorkflowMergeInput): WorkflowMergeResult {
  const local = parsePayload(input.local);
  const remote = parsePayload(input.remote);
  const decisions = input.decisions ?? {};
  if (!input.base) return unbasedMerge(local, remote, decisions);
  const base = parsePayload(input.base);
  const context: MergeContext = { autoMergedChangeCount: 0, conflicts: [], decisions };
  const baseGraph = base.editorGraph;
  const localGraph = local.editorGraph;
  const remoteGraph = remote.editorGraph;

  const schemaVersion = mergeValue(
    context,
    {
      entityId: 'workflow',
      entityType: 'workflow',
      kind: 'both-modified',
      path: '/editorGraph/schemaVersion',
    },
    present(baseGraph.schemaVersion!),
    present(localGraph.schemaVersion!),
    present(remoteGraph.schemaVersion!),
  );
  const entryNodeId = mergeValue(
    context,
    {
      entityId: 'workflow',
      entityType: 'workflow',
      kind: 'entry-node',
      path: '/editorGraph/entryNodeId',
    },
    present(baseGraph.entryNodeId!),
    present(localGraph.entryNodeId!),
    present(remoteGraph.entryNodeId!),
  );
  const inputSchema = mergeValue(
    context,
    {
      entityId: 'inputSchema',
      entityType: 'input',
      kind: 'both-modified',
      path: '/inputSchema',
    },
    present(base.inputSchema),
    present(local.inputSchema),
    present(remote.inputSchema),
  );

  const payload: WorkflowAuthoringPayload = {
    editorGraph: {
      schemaVersion: schemaVersion.value!,
      entryNodeId: entryNodeId.value!,
      nodes: mergeEntities(
        context,
        'node',
        baseGraph.nodes!,
        localGraph.nodes!,
        remoteGraph.nodes!,
      ),
      edges: mergeEntities(
        context,
        'edge',
        baseGraph.edges!,
        localGraph.edges!,
        remoteGraph.edges!,
      ),
    },
    inputSchema: inputSchema.value as WorkflowAuthoringPayload['inputSchema'],
  };
  return finish(context, payload, { base, local, remote });
}
