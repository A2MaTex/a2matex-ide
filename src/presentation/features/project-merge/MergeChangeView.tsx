import { useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

import type {
  WorkflowMergeConflict,
  WorkflowMergeDecision,
  WorkflowMergeValue,
} from '@domain/project/workflow-merge.types';
import { Button } from '@presentation/components/ui/button';

interface MergeChangeViewProps {
  busy: boolean;
  conflict: WorkflowMergeConflict | null;
  cloudLabel: string;
  decision: WorkflowMergeDecision | undefined;
  localLabel: string;
  onResolve(decision: WorkflowMergeDecision | null): Promise<void>;
}

function formatted(value: WorkflowMergeValue) {
  return value.present ? JSON.stringify(value.value, null, 2) : 'Not present';
}

function resultValue(
  conflict: WorkflowMergeConflict,
  decision: WorkflowMergeDecision | undefined,
): WorkflowMergeValue {
  const resolution = decision?.resolution ?? conflict.resolution;
  if (resolution === 'remote') return conflict.remote;
  if (resolution === 'custom' && decision?.resolution === 'custom') {
    return { present: true, value: decision.value };
  }
  return conflict.local;
}

function resultLabel(
  conflict: WorkflowMergeConflict,
  decision: WorkflowMergeDecision | undefined,
  localLabel: string,
) {
  const resolution = decision?.resolution ?? conflict.resolution;
  if (resolution === 'remote') return 'Result · Cloud selected';
  if (resolution === 'local') return 'Result · Local selected';
  if (resolution === 'custom') return 'Result · Custom value';
  return localLabel;
}

interface DiffLine {
  number: number;
  text: string;
}

interface DiffRow {
  changed: boolean;
  left?: DiffLine;
  right?: DiffLine;
}

type LineOperation =
  | { kind: 'equal'; left: DiffLine; right: DiffLine }
  | { kind: 'removed'; line: DiffLine }
  | { kind: 'added'; line: DiffLine };

function pairedRows(removed: DiffLine[], added: DiffLine[]): DiffRow[] {
  return Array.from({ length: Math.max(removed.length, added.length) }, (_, index) => ({
    changed: true,
    left: removed[index],
    right: added[index],
  }));
}

function rowsFromOperations(operations: LineOperation[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    rows.push(...pairedRows(removed, added));
    removed = [];
    added = [];
  };
  for (const operation of operations) {
    if (operation.kind === 'removed') removed.push(operation.line);
    else if (operation.kind === 'added') added.push(operation.line);
    else {
      flush();
      rows.push({ changed: false, left: operation.left, right: operation.right });
    }
  }
  flush();
  return rows;
}

function boundedLineDiff(leftValue: string, rightValue: string): DiffRow[] {
  const left = leftValue.split('\n').map((text, index) => ({ text, number: index + 1 }));
  const right = rightValue.split('\n').map((text, index) => ({ text, number: index + 1 }));
  if (left.length * right.length > 250_000) {
    let prefix = 0;
    while (
      prefix < left.length &&
      prefix < right.length &&
      left[prefix]!.text === right[prefix]!.text
    ) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < left.length - prefix &&
      suffix < right.length - prefix &&
      left[left.length - suffix - 1]!.text === right[right.length - suffix - 1]!.text
    ) {
      suffix += 1;
    }
    return [
      ...left.slice(0, prefix).map((line, index) => ({
        changed: false,
        left: line,
        right: right[index],
      })),
      ...pairedRows(
        left.slice(prefix, left.length - suffix),
        right.slice(prefix, right.length - suffix),
      ),
      ...left.slice(left.length - suffix).map((line, index) => ({
        changed: false,
        left: line,
        right: right[right.length - suffix + index],
      })),
    ];
  }

  const matrix = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1));
  for (let leftIndex = left.length - 1; leftIndex >= 0; leftIndex -= 1) {
    for (let rightIndex = right.length - 1; rightIndex >= 0; rightIndex -= 1) {
      matrix[leftIndex]![rightIndex] =
        left[leftIndex]!.text === right[rightIndex]!.text
          ? matrix[leftIndex + 1]![rightIndex + 1]! + 1
          : Math.max(matrix[leftIndex + 1]![rightIndex]!, matrix[leftIndex]![rightIndex + 1]!);
    }
  }
  const operations: LineOperation[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length || rightIndex < right.length) {
    if (
      leftIndex < left.length &&
      rightIndex < right.length &&
      left[leftIndex]!.text === right[rightIndex]!.text
    ) {
      operations.push({ kind: 'equal', left: left[leftIndex]!, right: right[rightIndex]! });
      leftIndex += 1;
      rightIndex += 1;
    } else if (
      rightIndex >= right.length ||
      (leftIndex < left.length &&
        matrix[leftIndex + 1]![rightIndex]! >= matrix[leftIndex]![rightIndex + 1]!)
    ) {
      operations.push({ kind: 'removed', line: left[leftIndex]! });
      leftIndex += 1;
    } else {
      operations.push({ kind: 'added', line: right[rightIndex]! });
      rightIndex += 1;
    }
  }
  return rowsFromOperations(operations);
}

function highlightedJson(line: string): ReactNode[] {
  const pattern = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?)|\b(true|false|null)\b/g;
  const output: ReactNode[] = [];
  let offset = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > offset) output.push(line.slice(offset, index));
    const token = match[0];
    const isKey =
      token.startsWith('"') &&
      line
        .slice(index + token.length)
        .trimStart()
        .startsWith(':');
    output.push(
      <span
        key={`${index}-${token}`}
        className={
          isKey
            ? 'text-(--merge-code-key)'
            : token.startsWith('"')
              ? 'text-(--merge-code-string)'
              : /^(true|false|null)$/.test(token)
                ? 'text-(--merge-code-literal)'
                : 'text-(--merge-code-number)'
        }
      >
        {token}
      </span>,
    );
    offset = index + token.length;
  }
  if (offset < line.length) output.push(line.slice(offset));
  return output;
}

function CodeCell({
  line,
  side,
  changed,
}: {
  line?: DiffLine;
  side: 'left' | 'right';
  changed: boolean;
}) {
  const tone = changed
    ? side === 'left'
      ? 'bg-[var(--merge-code-delete)]'
      : 'bg-[var(--merge-code-add)]'
    : 'bg-[var(--merge-code-bg)]';
  return (
    <div className={`grid min-w-0 grid-cols-[3.5rem_minmax(max-content,1fr)] ${tone}`}>
      <span className="select-none border-r border-(--merge-code-border) px-3 py-0.5 text-right font-mono text-[11px] leading-5 text-(--merge-code-muted)">
        {line?.number ?? ''}
      </span>
      <pre className="min-h-6 px-3 py-0.5 font-mono text-xs leading-5 text-(--merge-code-text)">
        {line ? highlightedJson(line.text) : ' '}
      </pre>
    </div>
  );
}

function SideBySideDiff({
  busy,
  modified,
  onUseCloud,
  original,
}: {
  busy: boolean;
  modified: string;
  onUseCloud(): void;
  original: string;
}) {
  const rows = useMemo(() => boundedLineDiff(original, modified), [modified, original]);
  const firstChangedRow = rows.findIndex((row) => row.changed);
  return (
    <div className="h-[min(62vh,44rem)] min-h-96 overflow-auto bg-(--merge-code-bg)">
      <div className="min-w-272">
        {rows.map((row, index) => {
          const showsUseCloudAction = index === firstChangedRow;
          return (
            <div
              key={`${row.left?.number ?? 'x'}-${row.right?.number ?? 'x'}-${index}`}
              className="grid grid-cols-[minmax(0,1fr)_2.75rem_minmax(0,1fr)]"
            >
              <div className="min-w-0">
                <CodeCell line={row.left} side="left" changed={row.changed} />
              </div>
              <div className="relative grid place-items-center border-x border-(--merge-code-border) bg-(--merge-code-gutter)">
                {showsUseCloudAction ? (
                  <button
                    type="button"
                    aria-label="Replace the local value with the cloud value for this conflict"
                    title="Use the Cloud value for this entire conflict"
                    disabled={busy}
                    onClick={onUseCloud}
                    className="grid size-7 place-items-center rounded border border-border bg-(--surface) text-foreground shadow-sm transition-colors hover:border-primary hover:bg-(--primary-soft) hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className="min-w-0">
                <CodeCell line={row.right} side="right" changed={row.changed} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MergeChangeView({
  busy,
  cloudLabel,
  conflict,
  decision,
  localLabel,
  onResolve,
}: MergeChangeViewProps) {
  const [custom, setCustom] = useState(() =>
    decision?.resolution === 'custom'
      ? JSON.stringify(decision.value, null, 2)
      : conflict?.local.present
        ? JSON.stringify(conflict.local.value, null, 2)
        : 'null',
  );
  const [customError, setCustomError] = useState<string | null>(null);

  if (!conflict) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-sm text-muted-foreground">
        The structural merge has no manual conflicts. Review Result, then save it locally.
      </div>
    );
  }

  const applyCustom = async () => {
    try {
      const value = JSON.parse(custom);
      setCustomError(null);
      await onResolve({ resolution: 'custom', value });
    } catch (error) {
      setCustomError(error instanceof SyntaxError ? 'Enter valid JSON.' : 'Unable to save value.');
    }
  };
  const currentResult = resultValue(conflict, decision);
  const currentResultLabel = resultLabel(conflict, decision, localLabel);
  const usesCloud = (decision?.resolution ?? conflict.resolution) === 'remote';

  return (
    <div className="h-full overflow-auto text-(--merge-code-text)">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-(--merge-code-border) px-5 py-4">
        <div>
          <h2 className="mt-1 text-base font-semibold">Compare and resolve</h2>
          <p className="mt-1 text-xs text-(--merge-code-muted)">Merge conflict before syncing</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Button
            size="sm"
            variant={conflict.resolution === 'local' ? 'default' : 'secondary'}
            disabled={busy}
            onClick={() => void onResolve({ resolution: 'local' })}
          >
            Use local
          </Button>
          <Button
            size="sm"
            variant={conflict.resolution === 'remote' ? 'default' : 'secondary'}
            disabled={busy}
            onClick={() => void onResolve({ resolution: 'remote' })}
          >
            Use cloud
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || conflict.resolution === null}
            onClick={() => void onResolve(null)}
          >
            Reset
          </Button>
        </div>
      </div>

      <section
        className="border-b border-(--merge-code-border)"
        aria-label="Side-by-side local and cloud diff"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_2.75rem_minmax(0,1fr)] bg-(--merge-code-header) text-xs font-semibold">
          <div className="px-4 py-2.5" aria-live="polite">
            <span
              className={`mr-2 inline-block size-2 rounded-full ${usesCloud ? 'bg-success' : 'bg-primary'}`}
            />
            {currentResultLabel}
          </div>
          <div className="bg-(--merge-code-gutter)" />
          <div className="px-4 py-2.5">
            <span className="mr-2 inline-block size-2 rounded-full bg-success" />
            {cloudLabel}
          </div>
        </div>
        <SideBySideDiff
          busy={busy}
          original={formatted(currentResult)}
          modified={formatted(conflict.remote)}
          onUseCloud={() => void onResolve({ resolution: 'remote' })}
        />
      </section>

      <details className="group border-b border-(--merge-code-border) bg-(--merge-code-bg) px-5 py-4">
        <summary className="cursor-pointer text-xs font-semibold text-(--merge-code-text) outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Edit a custom result
          <span className="ml-2 font-normal text-(--merge-code-muted)">
            Use this only when neither side is correct.
          </span>
        </summary>
        <div className="mt-4 text-sm">
          <label htmlFor="merge-custom-value" className="text-xs font-semibold">
            Custom result (JSON)
          </label>
          <p className="mt-1 text-[11px] text-(--merge-code-muted)">
            Strings must include JSON quotes. Main validates the value again before saving.
          </p>
          <textarea
            id="merge-custom-value"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            className="mt-3 min-h-64 w-full resize-y rounded-md border border-(--merge-code-border) bg-(--merge-code-bg) p-3 font-mono text-xs text-(--merge-code-text) outline-none"
            spellCheck={false}
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span role={customError ? 'alert' : undefined} className="text-xs text-destructive">
              {customError}
            </span>
            <Button size="sm" disabled={busy} onClick={() => void applyCustom()}>
              Apply custom value
            </Button>
          </div>
        </div>
      </details>
    </div>
  );
}
