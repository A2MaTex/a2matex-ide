import { AlertTriangle, XCircle } from 'lucide-react';
import {
  workflowValidationDiagnosticContent,
  type WorkflowValidationDiagnostic,
} from '@application/workflow-validation/workflow-validation';
import type { WorkflowDocument, WorkflowNode } from '@domain/project/project';
import type { NodeDefinition } from '@domain/workflow/node-definition';
import type { JsonValue } from '@shared/types/json-value';
import { variableConfigShape } from '@domain/workflow/set-variable';
import { reportRowsSchema } from '@domain/workflow/save-report';
import { switchRules } from '@domain/workflow/node-definition';
import { Button } from '@presentation/components/ui/button';

export interface WorkflowDiagnosticContext {
  workflow?: WorkflowDocument;
  catalog: readonly NodeDefinition[];
  nodeLabels?: Readonly<Record<string, string>>;
  onOpenNode(nodeId: string): void;
  onSelectEdge?(edgeId: string): void;
}

function object(value: JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function fieldLabel(
  node: WorkflowNode,
  definition: NodeDefinition | undefined,
  path: WorkflowValidationDiagnostic['path'],
) {
  const section = path.findIndex(
    (part) => part === 'bindings' || part === 'inputs' || part === 'config',
  );
  const field = path[section + 1];
  if (section < 0 || typeof field !== 'string') return undefined;
  const binding = path[section] !== 'config';
  if (binding && node.type === 'flow.set_variable') {
    const parsed = variableConfigShape.safeParse(node.config);
    if (parsed.success) {
      const config = parsed.data;
      if (config.operation === 'CALCULATE') {
        if (field === config.initialInputKey) return 'Start with';
        const step = config.steps.findIndex((row) => row.inputKey === field);
        if (step >= 0) return `Step ${step + 1} value`;
      }
      if (config.operation === 'BUILD_TEXT') {
        const part = config.parts.findIndex((row) => row.inputKey === field);
        if (part >= 0) return `Part ${part + 1} value`;
      }
      if (field === 'value') return config.operation === 'CONVERT' ? 'Value to convert' : 'Value';
    }
  }
  if (binding && node.type === 'flow.save_report') {
    const parsed = reportRowsSchema.safeParse(node.config);
    const row = parsed.success
      ? parsed.data.fields.find((row) => row.inputKey === field)
      : undefined;
    if (row) return `Report field “${row.name}”`;
  }
  if (binding && definition?.switch) {
    if (field === 'value') return 'Value to compare';
    const branch = switchRules(node.config).findIndex((rule) => rule.id === field);
    if (branch >= 0) return `Branch ${branch + 1} · Compare with`;
  }
  if (binding && node.type === 'network.http.request') {
    if (field === 'requestPath') return 'Path';
    if (object(node.config.authorization)?.inputKey === field) return 'Authorization';
    for (const [rows, label] of [
      [node.config.query, 'Query parameter'],
      [node.config.headers, 'Header'],
      [object(node.config.body)?.fields, 'Body field'],
      [object(node.config.body)?.slots, 'JSON body field'],
    ] as const) {
      const row = Array.isArray(rows)
        ? rows.map(object).find((row) => row?.inputKey === field)
        : undefined;
      if (row) return `${label} “${row.name ?? row.pointer ?? ''}”`;
    }
  }
  if (field === 'selector_id') return 'Resource ID';
  const schema = binding ? definition?.inputVariables : definition?.properties;
  const title = schema?.properties[field]?.title;
  if (title) return title;
  // Internal binding keys (including Switch rule UUIDs) are not user-facing names.
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(field)) return binding ? 'Input' : 'Configuration';
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (char) => char.toUpperCase());
}

export function WorkflowDiagnosticRow({
  diagnostic,
  severity,
  context,
}: {
  diagnostic: WorkflowValidationDiagnostic;
  severity: 'error' | 'warning';
  context: WorkflowDiagnosticContext;
}) {
  const node = context.workflow?.nodes.find((node) => node.id === diagnostic.nodeId);
  const edge = context.workflow?.edges.find((edge) => edge.id === diagnostic.edgeId);
  const definition = context.catalog.find((definition) => definition.type === node?.type);
  const customName = node?.editor.name?.trim();
  const nodeName = node
    ? customName || definition?.displayName || node.type.replaceAll(/[._]/g, ' ')
    : diagnostic.nodeId
      ? context.nodeLabels?.[diagnostic.nodeId] || 'Unavailable node'
      : undefined;
  const field = node ? fieldLabel(node, definition, diagnostic.path) : undefined;
  const location = [nodeName ?? (diagnostic.edgeId ? 'Connection' : undefined), field]
    .filter(Boolean)
    .join(' · ');
  const display = workflowValidationDiagnosticContent(diagnostic);
  const Icon = severity === 'error' ? XCircle : AlertTriangle;
  return (
    <div className="flex items-start gap-2 px-4 py-2">
      <Icon
        className={`mt-0.5 size-3.5 shrink-0 ${severity === 'error' ? 'text-destructive' : 'text-warning'}`}
      />
      <div className="min-w-0 flex-1">
        {location && (
          <p className="break-words text-[11px] font-semibold text-foreground">{location}</p>
        )}
        <p className="text-[11px] font-medium text-secondary-foreground">{display.title}</p>
        <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">{display.message}</p>
        {diagnostic.nodeId && !node && (
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            This node is no longer available in this workflow.
          </p>
        )}
        {node ? (
          <Button
            size="sm"
            variant="ghost"
            className="mt-1 h-auto p-0 text-[11px] text-primary underline-offset-2 hover:underline"
            aria-label={`Open node ${nodeName}`}
            onClick={() => context.onOpenNode(node.id)}
          >
            Open node
          </Button>
        ) : edge && context.onSelectEdge ? (
          <Button
            size="sm"
            variant="ghost"
            className="mt-1 h-auto p-0 text-[11px] text-primary underline-offset-2 hover:underline"
            onClick={() => context.onSelectEdge?.(edge.id)}
          >
            Show connection
          </Button>
        ) : null}
      </div>
    </div>
  );
}
