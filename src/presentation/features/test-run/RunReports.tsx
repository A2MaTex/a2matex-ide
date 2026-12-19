import { useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import type { RuntimeRunSnapshot } from '@application/runtime/runtime.types';
import { runtimeUuidV4Schema } from '@application/runtime/runtime.schema';
import { Button } from '@presentation/components/ui/button';
import { useRunReports } from './useRunReports';

export function RunReports({
  snapshot,
  visible,
}: {
  snapshot: RuntimeRunSnapshot | null;
  visible: boolean;
}) {
  const [historicalId, setHistoricalId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [starts, setStarts] = useState<Array<number | undefined>>([undefined]);
  const runGroupId = historicalId ?? snapshot?.runGroup.id ?? null;
  const current = snapshot?.runGroup.id === runGroupId ? snapshot : null;
  const { page, error, loading, refresh } = useRunReports(
    runGroupId,
    starts.at(-1),
    current?.runGroup.status ?? null,
    visible,
  );

  if (!visible) return null;
  const openSaved = (event: React.FormEvent) => {
    event.preventDefault();
    const id = input.trim();
    if (!runtimeUuidV4Schema.safeParse(id).success) {
      setInputError('Enter a valid saved run ID.');
      return;
    }
    setInputError(null);
    setHistoricalId(id);
    setCopied(false);
    setStarts([undefined]);
  };
  return (
    <section aria-label="Execution results" className="space-y-3 p-4 text-xs">
      <form onSubmit={openSaved} className="flex flex-wrap items-end gap-2">
        <label className="min-w-60 flex-1 space-y-1">
          Open saved run
          <input
            aria-label="Saved run ID"
            className="block h-8 w-full rounded border border-border bg-background px-2 font-mono"
            placeholder="Paste a run ID"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        <Button size="sm" variant="secondary" type="submit">
          Open saved run
        </Button>
        {historicalId && snapshot ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setHistoricalId(null);
              setStarts([undefined]);
              setCopied(false);
            }}
          >
            Current run
          </Button>
        ) : null}
      </form>
      {inputError ? (
        <p role="alert" className="text-destructive">
          {inputError}
        </p>
      ) : null}
      {!runGroupId ? (
        <p className="text-muted-foreground">
          Run a workflow with Save Report, or open a saved run by ID.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all">{runGroupId}</code>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Copy run ID"
              onClick={async () => {
                try {
                  setCopied(
                    (await window.studioHost?.system.writeClipboardText(runGroupId)) ?? false,
                  );
                } catch {
                  setCopied(false);
                }
              }}
            >
              <Copy />
              {copied ? 'Copied' : 'Copy ID'}
            </Button>
            <span>{current?.runGroup.status ?? page?.status ?? 'Loading saved run…'}</span>
            <Button size="sm" variant="secondary" disabled={loading} onClick={refresh}>
              <RefreshCw />
              Refresh
            </Button>
          </div>
          {current ? (
            <div aria-label="Run summary" className="flex flex-wrap gap-3 text-muted-foreground">
              {Object.entries(current.runGroup.summary).map(([name, count]) => (
                <span key={name}>
                  {name}: <strong className="text-foreground">{count}</strong>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground">
              Historical report. Group summary is unavailable in this view.
            </p>
          )}
          {loading ? (
            <p role="status" className="text-muted-foreground">
              Loading results…
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="rounded border border-warning/30 bg-warning/10 p-2 text-warning"
            >
              Could not refresh results. {error}{' '}
              {page ? 'Showing previously loaded results (stale).' : ''}
            </p>
          ) : null}
          {page ? (
            <>
              {page.columns.length === 0 ? <p>This workflow does not define a report.</p> : null}
              <div className="max-w-full overflow-x-auto rounded border border-border">
                <table className="w-full text-left" aria-label="Device execution results">
                  <thead className="bg-secondary">
                    <tr>
                      {['Device', 'Status', 'Last saved', ...page.columns.map((c) => c.name)].map(
                        (name, index) => (
                          <th key={index} className="whitespace-nowrap px-3 py-2 font-medium">
                            {name}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {page.devices.map((device) => (
                      <tr key={device.deviceExecutionId} className="border-t border-border">
                        <td className="whitespace-nowrap px-3 py-2 font-mono">
                          {device.adbSerial}
                        </td>
                        <td className="px-3 py-2">
                          {device.status}
                          {!device.report && page.columns.length > 0 ? (
                            <span className="block text-muted-foreground">No report saved</span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          {device.report ? (
                            <time dateTime={device.report.updatedAt}>
                              {new Date(device.report.updatedAt).toLocaleString()}
                            </time>
                          ) : (
                            '—'
                          )}
                        </td>
                        {page.columns.map((column) => {
                          const value =
                            device.report && Object.hasOwn(device.report.values, column.name)
                              ? device.report.values[column.name]
                              : undefined;
                          return (
                            <td
                              key={column.name}
                              className="max-w-md whitespace-pre-wrap break-words px-3 py-2"
                            >
                              {value === undefined ? (
                                '—'
                              ) : value === '' ? (
                                <span className="text-muted-foreground">Empty text</span>
                              ) : (
                                String(value)
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {page.devices.length === 0 ? (
                  <p className="p-3 text-muted-foreground">No devices on this page.</p>
                ) : null}
              </div>
              <nav aria-label="Results pagination" className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loading || starts.length === 1}
                  onClick={() => setStarts((old) => old.slice(0, -1))}
                >
                  Previous
                </Button>
                <span>Page {starts.length}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loading || page.nextAfterOrdinal === null}
                  onClick={() => {
                    if (page.nextAfterOrdinal !== null)
                      setStarts((old) => [...old, page.nextAfterOrdinal!]);
                  }}
                >
                  Next
                </Button>
              </nav>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
