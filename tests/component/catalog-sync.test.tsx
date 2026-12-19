import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { AddConnectedNodePanel } from '@presentation/features/workflow-editor/AddConnectedNodePanel';
import reportFixtureText from '../fixtures/save-report-parity.json?raw';
import type ReportFixture from '../fixtures/save-report-parity.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';
import type { ProjectRepository } from '@application/project/project-repository';
import type { ProjectCloudClient } from '@application/project/project-cloud';
import { createNodeCatalogStore } from '@presentation/stores/node-catalog-store';
import { createProjectStore } from '@presentation/stores/project-store';
import { NodeCatalogContext } from '@presentation/features/node-catalog/node-catalog-context';
import { NodeCatalogProvider } from '@presentation/features/node-catalog/NodeCatalogProvider';
import { useNodeCatalogStore } from '@presentation/features/node-catalog/use-node-catalog-store';
import { ProjectStoreContext } from '@presentation/features/project-session/project-store-context';
import { AuthContext, type AuthContextValue } from '@presentation/features/auth/auth-context';
import { NodePalette } from '@presentation/features/workflow-editor/NodePalette';
import { ProjectHomePage } from '@presentation/pages/ProjectHomePage';
import fixture from '../fixtures/find-item-workflow.json';

afterEach(cleanup);
const saved: NodeCatalogSnapshot = {
  schemaVersion: 1,
  scope: { server: 'https://catalog.example.test', account: 'alice', runtimeVersion: '0.4.0' },
  catalogHash: 'a'.repeat(64),
  fetchedAt: '2026-12-11T00:00:00Z',
  status: 'cached',
  nodes: parseNodeCatalogResponse({
    data: { catalogHash: 'a'.repeat(64), nodes: fixture.catalog },
    statusCode: 200,
  }).nodes,
};
const emptyIndex = { projects: [], refreshedAt: null, source: 'cache', warning: null };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function PaletteConsumer({ onAdd = vi.fn() }: { onAdd?: () => void }) {
  const state = useNodeCatalogStore((state) => state);
  return (
    <NodePalette
      catalog={state.catalog}
      status={state.status}
      error={state.error}
      warning={state.warning}
      refreshing={state.refreshing}
      startNodeExists={false}
      onRetry={() => void state.refresh()}
      onAdd={onAdd}
      expanded
      onExpandedChange={vi.fn()}
    />
  );
}

describe('entry-page catalog/project sync and offline palette', () => {
  it('groups stable utility types and hides deferred nodes in both cached add menus', () => {
    const reportFixture: typeof ReportFixture = JSON.parse(reportFixtureText);
    const report = toWorkflowNodeCatalog(
      parseNodeCatalogResponse({
        statusCode: 200,
        data: { catalogHash: 'b'.repeat(64), nodes: [reportFixture.definition] },
      }).nodes,
    )[0]!;
    const setVariable = { ...report, type: 'flow.set_variable', displayName: 'Set Variable' };
    const log = { ...report, type: 'utility.log', displayName: 'Log' };
    const wait = { ...report, type: 'flow.wait_variable', displayName: 'Wait for Variable' };
    const cached = toWorkflowNodeCatalog([
      {
        ...saved.nodes[0]!,
        type: 'flow.set_variable',
        displayName: 'Set Variable',
        category: 'FLOW',
      },
    ]);
    expect(cached[0]!.category).toBe('Utility');
    expect(report.category).toBe('Utility');
    const catalog = [report, setVariable, log, wait];
    const onAdd = vi.fn();
    const palette = render(
      <NodePalette
        catalog={catalog}
        status="ready"
        error={null}
        startNodeExists={false}
        onRetry={vi.fn()}
        onAdd={onAdd}
        expanded
        onExpandedChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Utility', { exact: true })).toBeTruthy();
    expect(screen.queryByText('Wait for Variable', { exact: true })).toBeNull();
    expect(screen.queryByText('Log', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save Report', exact: true }));
    expect(onAdd).toHaveBeenCalledWith(report);
    palette.unmount();
    render(
      <AddConnectedNodePanel
        catalog={catalog}
        sourcePort={report.connectionOutputs![0]!}
        position={{ x: 0, y: 0 }}
        onChoose={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Save Report', { exact: true })).toBeTruthy();
    expect(screen.getByText('Set Variable', { exact: true })).toBeTruthy();
    expect(screen.queryByText('Wait for Variable', { exact: true })).toBeNull();
    expect(screen.queryByText('Log', { exact: true })).toBeNull();
    expect(catalog).toHaveLength(4);
  });

  it('starts both refreshes independently, keeps cached nodes enabled, and retries both with Sync', async () => {
    const pending = deferred<NodeCatalogSnapshot>();
    const client = {
      load: vi.fn().mockResolvedValue(saved),
      refresh: vi.fn().mockReturnValue(pending.promise),
    };
    const catalog = createNodeCatalogStore(client, 'alice', '0.4.0');
    const cloud = {
      load: vi.fn().mockResolvedValue(emptyIndex),
      refresh: vi.fn().mockRejectedValue(new Error('Backend offline')),
    };
    const repository = { list: vi.fn().mockResolvedValue([]) };
    const projects = createProjectStore(repository as unknown as ProjectRepository, {
      cloud: cloud as unknown as ProjectCloudClient,
    });
    const onAdd = vi.fn();
    render(
      <MemoryRouter>
        <ProjectStoreContext.Provider value={projects}>
          <NodeCatalogContext.Provider value={catalog}>
            <ProjectHomePage />
            <PaletteConsumer onAdd={onAdd} />
          </NodeCatalogContext.Provider>
        </ProjectStoreContext.Provider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(client.refresh).toHaveBeenCalledTimes(1));
    expect(cloud.refresh).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Node palette' })).getByRole('button', {
        name: 'Find Item',
        exact: true,
      }),
    );
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Syncing…', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    await act(async () => pending.resolve({ ...saved, status: 'cached-offline' }));
    expect(catalog.getState().status).toBe('ready');
    expect(screen.getAllByText(/Offline — using saved node catalog/).length).toBeGreaterThan(0);
    const fresh = {
      ...saved,
      catalogHash: 'b'.repeat(64),
      status: 'fresh' as const,
      nodes: saved.nodes.map((n) =>
        n.type === 'android.find_item' ? { ...n, displayName: 'Find Item updated' } : n,
      ),
    };
    client.refresh.mockResolvedValue(fresh);
    cloud.refresh.mockResolvedValue({ ...emptyIndex, source: 'network' });
    fireEvent.click(screen.getByRole('button', { name: 'Sync', exact: true }));
    await waitFor(() => expect(cloud.refresh).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.refresh).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole('button', { name: 'Find Item updated', exact: true }),
    ).toBeTruthy();
    expect(catalog.getState().warning).toBeNull();
    expect(client.load).toHaveBeenCalledTimes(1);
  });

  it('does not apply an old account response after switching accounts or signing out', async () => {
    const pending = deferred<NodeCatalogSnapshot>();
    const client = {
      load: vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce({
          ...saved,
          scope: { ...saved.scope, account: 'bob' },
          nodes: saved.nodes.map((n) => ({ ...n, displayName: 'Bob ' + n.displayName })),
        }),
      refresh: vi.fn(),
    };
    function Probe() {
      const load = useNodeCatalogStore((state) => state.load);
      const names = useNodeCatalogStore((state) =>
        state.catalog.map((node) => node.displayName).join(','),
      );
      useEffect(() => {
        void load();
      }, [load]);
      return <p data-testid="names">{names}</p>;
    }
    const view = (account: string | null) => (
      <AuthContext.Provider
        value={
          {
            session: account
              ? { status: 'authenticated', account, persistence: 'secure' }
              : { status: 'signed-out' },
            status: 'idle',
            error: null,
            login: vi.fn(),
            logout: vi.fn(),
            clearError: vi.fn(),
          } as AuthContextValue
        }
      >
        <NodeCatalogProvider client={client}>
          <Probe />
        </NodeCatalogProvider>
      </AuthContext.Provider>
    );
    const ui = render(view('alice'));
    await waitFor(() => expect(client.load).toHaveBeenCalledTimes(1));
    ui.rerender(view('bob'));
    await waitFor(() => expect(screen.getByTestId('names').textContent).toContain('Bob Find Item'));
    await act(async () => pending.resolve(saved));
    expect(screen.getByTestId('names').textContent).toContain('Bob Find Item');
    ui.rerender(view(null));
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe(''));
    expect(client.load).toHaveBeenCalledTimes(2);
  });
});
