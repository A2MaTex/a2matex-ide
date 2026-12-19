import type { ReactNode } from 'react';
import { AlertCircle, ListCheck, LoaderCircle, RotateCw, XCircle } from 'lucide-react';

import { workflowIssueContent } from '@application/workflow-validation/workflow-validation';
import type { WorkflowDocument } from '@domain/project/project';
import type { NodeDefinition } from '@domain/workflow/node-definition';
import { WorkflowDiagnosticRow, type WorkflowDiagnosticContext } from './WorkflowDiagnosticRow';
import type { WorkflowIssue } from '@domain/workflow/workflow-validator';
import { Button } from '@presentation/components/ui/button';
import { RunStatusPanel } from '@presentation/features/test-run/RunStatusPanel';
import { RunReports } from '@presentation/features/test-run/RunReports';
import type { TestRunExecutionState } from '@presentation/features/test-run/useTestRunExecution';
import type { WorkflowValidationRunState } from '@presentation/features/workflow-editor/useWorkflowValidation';
import { useEditorStore, type BottomPanelTab } from '@presentation/stores/editor-store';

interface ProblemsPanelProps {
  workflow: WorkflowDocument;
  runWorkflow?: WorkflowDocument;
  catalog: readonly NodeDefinition[];
  onOpenNode(nodeId: string): boolean | void;
  onOpenRunNode(nodeId: string): boolean | void;
  issues: WorkflowIssue[];
  revision: number;
  savedRevision: number;
  validation: WorkflowValidationRunState;
  onValidate(): void;
  onCheckRunControl(): void;
  onRunControl(action: 'PAUSE' | 'RESUME' | 'CANCEL'): void;
  onRecoverRun(): void;
  onRetryRunAdmission(): void;
  run: TestRunExecutionState;
  /** Device × node matrix shown at the top of the Run tab. */
  runMatrix?: ReactNode;
  visible?: boolean;
}

const tabs: { id: BottomPanelTab; label: string }[] = [
  { id: 'problems', label: 'Problems' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'output', label: 'Run' },
  { id: 'results', label: 'Results' },
];

function diagnosticPath(path: Array<string | number>) {
  if (path.length === 0) return '$';
  return path.reduce(
    (result, segment) =>
      typeof segment === 'number' ? `${result}[${segment}]` : `${result}.${segment}`,
    '$',
  );
}

function focusCanvasNode(nodeId: string) {
  const focus = () => {
    const node = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].find(
      (candidate) => candidate.dataset.id === nodeId,
    );
    node?.focus();
  };
  if (window.requestAnimationFrame) window.requestAnimationFrame(focus);
  else window.setTimeout(focus, 0);
}

function DiagnosticsContent({
  validation,
  onValidate,
  context,
}: {
  validation: WorkflowValidationRunState;
  onValidate(): void;
  context: WorkflowDiagnosticContext;
}) {
  if (validation.phase === 'idle') {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        <p>Workflow has not been validated on the server.</p>
        <Button className="mt-3" size="sm" variant="secondary" onClick={onValidate}>
          Validate saved workflow
        </Button>
      </div>
    );
  }

  if (validation.phase === 'saving' || validation.phase === 'validating') {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground" role="status">
        <LoaderCircle className="size-4 animate-spin text-primary" />
        {validation.phase === 'saving'
          ? 'Saving locally before validation…'
          : `Validating revision ${validation.revision}…`}
      </div>
    );
  }

  if (validation.phase === 'failed') {
    return (
      <div className="p-4" role="alert">
        <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3">
          <div className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-destructive">Validation did not run</p>
              <p className="mt-1 text-xs leading-5 text-secondary-foreground">
                {validation.error.message}
              </p>
            </div>
          </div>
          <Button className="mt-3" size="sm" variant="secondary" onClick={onValidate}>
            <RotateCw /> <span className="text-sm">Retry save and validate</span>
          </Button>
        </div>
      </div>
    );
  }

  const diagnostics = [
    ...validation.output.errors.map((diagnostic) => ({ diagnostic, severity: 'error' as const })),
    ...validation.output.warnings.map((diagnostic) => ({
      diagnostic,
      severity: 'warning' as const,
    })),
  ];

  return (
    <div>
      {validation.output.truncated ? (
        <div className="mx-3 mb-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs text-warning font-mono">
          Only the first 100 diagnostics are shown.
        </div>
      ) : null}

      {diagnostics.length > 0 ? (
        <div className="">
          {diagnostics.map(({ diagnostic, severity }, index) => (
            <WorkflowDiagnosticRow
              key={`${severity}:${diagnostic.code}:${diagnostic.nodeId ?? ''}:${diagnostic.edgeId ?? ''}:${diagnosticPath(diagnostic.path)}:${index}`}
              diagnostic={diagnostic}
              severity={severity}
              context={context}
            />
          ))}
        </div>
      ) : (
        <pre className="flex items-center p-4 font-mono text-xs leading-5 text-muted-foreground">
          <ListCheck size={14} /> No server diagnostics.
        </pre>
      )}
    </div>
  );
}

export function ProblemsPanel({
  workflow,
  runWorkflow,
  catalog,
  onOpenNode,
  onOpenRunNode,
  issues,
  savedRevision,
  validation,
  onValidate,
  onCheckRunControl,
  onRunControl,
  onRecoverRun,
  onRetryRunAdmission,
  run,
  runMatrix,
  visible = true,
}: ProblemsPanelProps) {
  const activeTab = useEditorStore((state) => state.activeBottomTab);
  const setActiveTab = useEditorStore((state) => state.setActiveBottomTab);
  const selectNode = useEditorStore((state) => state.selectNode);
  const selectEdge = useEditorStore((state) => state.selectEdge);
  const selectedNodeId = useEditorStore((state) => state.selectedNodeId);
  const diagnosticCount =
    validation.phase === 'completed'
      ? validation.output.errors.length + validation.output.warnings.length
      : 0;
  const runDiagnosticCount = run.validation
    ? run.validation.errors.length + run.validation.warnings.length
    : 0;

  const context: WorkflowDiagnosticContext = {
    workflow,
    catalog,
    onOpenNode: (nodeId) => {
      if (onOpenNode(nodeId) !== false) focusCanvasNode(nodeId);
    },
    onSelectEdge: selectEdge,
  };
  const runContext: WorkflowDiagnosticContext = {
    workflow: runWorkflow,
    catalog,
    nodeLabels: run.nodeLabels,
    onOpenNode: (nodeId) => {
      if (onOpenRunNode(nodeId) !== false) focusCanvasNode(nodeId);
    },
  };
  const runDiagnostics =
    run.validation &&
    [
      ...run.validation.errors.map((diagnostic) => ({ diagnostic, severity: 'error' as const })),
      ...run.validation.warnings.map((diagnostic) => ({
        diagnostic,
        severity: 'warning' as const,
      })),
    ].map(({ diagnostic, severity }, index) => (
      <WorkflowDiagnosticRow
        key={`${diagnostic.code}:${diagnosticPath(diagnostic.path)}:${index}`}
        diagnostic={diagnostic}
        severity={severity}
        context={runContext}
      />
    ));

  return (
    <section className="flex h-full flex-col bg-panel" aria-label="Problems and output panel">
      <div className="flex h-12 shrink-0 items-center gap-1 p-2 text-sm font-medium">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={
              'h-full px-3 text-[10px] font-medium' +
              (activeTab === tab.id
                ? 'text-foreground bg-blue-300/10 rounded-lg'
                : 'border-transparent text-muted-foreground hover:text-foreground')
            }
          >
            {tab.label}
            {tab.id === 'problems' && issues.length > 0 ? ` (${issues.length})` : ''}
            {tab.id === 'diagnostics' && diagnosticCount + runDiagnosticCount > 0
              ? ` (${diagnosticCount + runDiagnosticCount})`
              : ''}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === 'problems' ? (
          issues.length === 0 ? (
            <pre className="flex items-center p-4 font-mono text-xs leading-5 text-muted-foreground">
              <ListCheck size={14} /> No workflow problems detected.
            </pre>
          ) : (
            <div className="divide-y divide-border">
              {issues.map((entry) => {
                const display = workflowIssueContent(entry);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => entry.nodeId && selectNode(entry.nodeId)}
                    className="flex w-full items-start gap-2 px-4 py-2 text-left hover:bg-accent"
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <span className="min-w-0">
                      <span className="block text-[11px] font-medium text-secondary-foreground">
                        {display.title}
                      </span>
                      <span className="mt-0.5 block text-[10px] leading-4 text-muted-foreground">
                        {display.message}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )
        ) : activeTab === 'diagnostics' ? (
          <>
            {run.validation ? (
              <div className="mx-3 mb-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs">
                <p className="font-medium text-warning">Latest Test Run compilation</p>
                {runDiagnostics}
              </div>
            ) : null}
            <DiagnosticsContent validation={validation} onValidate={onValidate} context={context} />
          </>
        ) : activeTab === 'output' ? (
          <>
            {runMatrix}
            <RunStatusPanel
              diagnostics={runDiagnostics}
              state={run}
              onCheckControl={onCheckRunControl}
              onControl={onRunControl}
              onRecover={onRecoverRun}
              onRetryAdmission={onRetryRunAdmission}
              selectedNodeId={selectedNodeId}
            />
          </>
        ) : null}
        <RunReports
          key={run.snapshot?.runGroup.id ?? 'no-run'}
          snapshot={run.snapshot}
          visible={visible && activeTab === 'results'}
        />
      </div>
      <div className="sr-only">Saved revision {savedRevision}</div>
    </section>
  );
}
