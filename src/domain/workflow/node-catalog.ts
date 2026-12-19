import { newSetVariableValues } from './set-variable';
import { newSaveReportValues } from './save-report';
import { newCallApiConfig } from './call-api';
import { bindingInputsFor, type NodeDefinition } from '@domain/workflow/node-definition';
import {
  defaultBindingFor,
  literalBinding,
  preferredBindingKind,
} from '@domain/workflow/workflow-binding';
import type { WorkflowBinding } from '@domain/project/project';
import type { JsonValue } from '@shared/types/json-value';
import { newFindConfig } from '@domain/android-inspector/find-item-config';

// Keep cached definitions readable for saved projects, but do not offer pending handlers.
const deferredAuthoringTypes = new Set([
  'flow.wait_variable',
  'flow.wait_for_variable',
  'utility.log',
]);

export function isAuthoringNode(definition: Pick<NodeDefinition, 'type'>): boolean {
  return !deferredAuthoringTypes.has(definition.type);
}

export function findNodeDefinition(
  type: string,
  version: number,
  catalog: readonly NodeDefinition[],
) {
  return catalog.find((definition) => definition.type === type && definition.version === version);
}

export function defaultNodeValuesFor(definition: NodeDefinition): {
  bindings: Record<string, WorkflowBinding>;
  config: Record<string, JsonValue>;
} {
  const bindings: Record<string, WorkflowBinding> = {};
  const config: Record<string, JsonValue> = {};
  if (definition.setVariable) return newSetVariableValues();
  if (definition.saveReport) return newSaveReportValues();
  if (definition.callApi)
    return { config: newCallApiConfig(), bindings: { requestPath: literalBinding('/') } };
  if (definition.findItem) return { bindings, config: newFindConfig() };
  for (const [name, property] of Object.entries(definition.properties.properties)) {
    if (property.default === undefined) continue;
    if (property.storage === 'config') config[name] = structuredClone(property.default);
    else if (definition.bindingInputs?.[name]?.required !== false) {
      bindings[name] = literalBinding(property.default);
    }
  }
  for (const [name, property] of Object.entries(definition.configSchema?.properties ?? {})) {
    if (property.default !== undefined && !Object.hasOwn(config, name)) {
      config[name] = structuredClone(property.default);
    }
  }
  if (definition.targeting && typeof config.targetMode !== 'string') {
    const initialMode = definition.targeting.modes[0]?.mode;
    if (initialMode) config.targetMode = initialMode;
  }
  for (const [name, input] of Object.entries(bindingInputsFor(definition, config))) {
    if (Object.hasOwn(bindings, name)) continue;
    if (input.required && input.valueSchema?.default !== undefined && input.bindingKinds.LITERAL) {
      bindings[name] = literalBinding(input.valueSchema.default);
      continue;
    }
    const kind = input.required ? preferredBindingKind(input) : undefined;
    if (kind) bindings[name] = defaultBindingFor(input, kind);
  }
  if (definition.switch && !Array.isArray(config.rules)) {
    const operator = definition.switch.operators[0];
    if (operator) {
      const id = globalThis.crypto.randomUUID();
      config.rules = [{ id, operator: operator.value }];
      const kind = preferredBindingKind(definition.switch.operand);
      if (operator.operandCount === 1 && kind) {
        bindings[id] = defaultBindingFor(definition.switch.operand, kind);
      }
    }
  }
  return { bindings, config };
}
