import type { WorkflowMergeConflict } from '@domain/project/workflow-merge.types';
import { cn } from '@shared/utils/cn';

interface MergeSidebarProps {
  conflicts: readonly WorkflowMergeConflict[];
  onSelect(conflictId: string): void;
  selectedId: string | null;
}

const groupLabels: Record<WorkflowMergeConflict['entityType'], string> = {
  metadata: 'Project details',
  workflow: 'Workflow settings',
  node: 'Nodes',
  edge: 'Edges',
  input: 'Workflow inputs',
};

export function MergeSidebar({ conflicts, onSelect, selectedId }: MergeSidebarProps) {
  const groups = Object.entries(groupLabels)
    .map(([entityType, label]) => ({
      entityType: entityType as WorkflowMergeConflict['entityType'],
      label,
      items: conflicts.filter((conflict) => conflict.entityType === entityType),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <nav
      aria-label="Merge changes"
      className="h-full overflow-auto border-r border-border bg-panel"
    >
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Changed items
        </h2>
      </div>
      {groups.length === 0 ? (
        <p className="px-4 py-6 text-xs leading-5 text-muted-foreground">
          No manual conflicts. Review the auto-merged result before saving.
        </p>
      ) : (
        groups.map((group) => (
          <section key={group.entityType} aria-labelledby={`merge-group-${group.entityType}`}>
            <h3
              id={`merge-group-${group.entityType}`}
              className="border-b border-border/70 bg-secondary/35 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {group.label} ({group.items.length})
            </h3>
            {group.items.map((conflict) => (
              <button
                key={conflict.id}
                type="button"
                onClick={() => onSelect(conflict.id)}
                className={cn(
                  'block w-full border-b border-border/50 px-4 py-3 text-left outline-none transition hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  selectedId === conflict.id ? 'bg-accent/70' : undefined,
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs text-foreground">
                    {conflict.entityId}
                  </span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider',
                      conflict.resolution
                        ? 'bg-success/15 text-success'
                        : 'bg-warning/15 text-warning',
                    )}
                  >
                    {conflict.resolution ?? 'unresolved'}
                  </span>
                </span>
              </button>
            ))}
          </section>
        ))
      )}
    </nav>
  );
}
