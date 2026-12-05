import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import queryCatalog from '../fixtures/element-query-catalog.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import type { WorkflowBinding, WorkflowDocument, WorkflowNode } from '@domain/project/project';
import type { WorkflowCommand } from '@domain/workflow/workflow-commands';
import type { InspectorNode, InspectorSnapshot } from '@domain/android-inspector/android-inspector';
import { NodeConfigurationInspector } from '@presentation/features/workflow-editor/NodeConfigurationInspector';
import { useAndroidCaptureStore } from '@presentation/features/android-inspector/android-capture-store';

const catalog = toWorkflowNodeCatalog(
  queryCatalog.map((n) => catalogNodeDefinitionSchema.parse(n)),
);
const check = catalog.find((n) => n.type === 'android.check_element')!;
const noCapture = vi.fn(async () => false);
const loadDevices = vi.fn(async () => {});
let revision = 1;
function show(bindings: Record<string, WorkflowBinding> = {}) {
  const node: WorkflowNode = {
    id: 'query',
    type: check.type,
    config: {},
    bindings: { selector_id: { kind: 'LITERAL', value: 'com.example:id/submit' }, ...bindings },
    errorPolicy: 'STOP',
    editor: { x: 0, y: 0 },
  };
  const workflow: WorkflowDocument = {
    schemaVersion: 1,
    entryNodeId: 'query',
    nodes: [node],
    edges: [],
  };
  const execute = vi.fn<(command: WorkflowCommand) => boolean>(() => true);
  const props = {
    catalog,
    workflow,
    workflowInputSchema: {
      type: 'object',
      properties: { resourceId: { type: 'string' } },
      required: ['resourceId'],
      additionalProperties: false,
    },
    node,
    revision,
    issues: [],
    execute,
    onDirtyChange: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
  };
  function Harness() {
    const [current, setCurrent] = useState(node);
    const [currentRevision, setRevision] = useState(revision);
    return (
      <NodeConfigurationInspector
        {...props}
        node={current}
        workflow={{ ...workflow, nodes: [current] }}
        revision={currentRevision}
        execute={(command) => {
          execute(command);
          if (command.type === 'node.commitConfiguration') {
            setCurrent({
              ...current,
              config: command.payload.config,
              bindings: command.payload.bindings,
              errorPolicy: command.payload.errorPolicy,
            });
            setRevision((value) => value + 1);
          }
          return true;
        }}
      />
    );
  }
  const result = render(<Harness />);
  return { ...result, execute, props };
}
function saved(execute: ReturnType<typeof show>['execute']) {
  const command = execute.mock.calls.at(-1)![0];
  if (command.type !== 'node.commitConfiguration') throw Error('unexpected command');
  return command.payload;
}
beforeEach(() => {
  revision++;
  vi.clearAllMocks();
  useAndroidCaptureStore.setState({
    devices: [],
    deviceId: '',
    snapshot: null,
    listState: 'ready',
    capturing: false,
    error: null,
    loadDevices,
    capture: noCapture,
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:test';
      }
      static revokeObjectURL() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('query configuration UI', () => {
  it('shows friendly fields and preserves omission while invalid edits block Save and Discard resets', () => {
    const { execute } = show();
    expect(screen.getByLabelText('Resource ID').getAttribute('type')).toBe('text');
    const wait = screen.getByLabelText('Wait up to (ms)') as HTMLInputElement;
    expect(wait.value).toBe('');
    expect(wait.placeholder).toBe('0 — check once');
    expect(screen.getByRole('option', { name: 'Default (0 ms — check once)' })).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    for (const value of ['1.5', '-1', '300001', '1e', ' ']) {
      fireEvent.change(wait, { target: { value } });
      expect(wait.value).toBe(value);
      expect(save.disabled).toBe(true);
      expect(screen.getByText('Enter a whole number from 0 to 300000 ms.')).toBeTruthy();
    }
    fireEvent.change(wait, { target: { value: '1e3' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(saved(execute).bindings.waitMs).toEqual({ kind: 'LITERAL', value: 1000 });
    fireEvent.change(wait, { target: { value: '0' } });
    fireEvent.click(save);
    expect(saved(execute).bindings.waitMs).toEqual({ kind: 'LITERAL', value: 0 });
    fireEvent.change(wait, { target: { value: '' } });
    fireEvent.click(save);
    expect(saved(execute).bindings).not.toHaveProperty('waitMs');
    fireEvent.change(wait, { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(wait.value).toBe('');
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Resource ID'), {
      target: { value: 'com.example:id/new' },
    });
    fireEvent.click(save);
    expect(saved(execute).bindings).not.toHaveProperty('waitMs');
    expect(saved(execute).config).toEqual({});
    expect(noCapture).not.toHaveBeenCalled();
  });
  it('preserves dynamic wait/selector references and picker cancellation', async () => {
    const { execute } = show({
      selector_id: { kind: 'WORKFLOW_INPUT', inputName: 'resourceId' },
      waitMs: { kind: 'FLOW_VARIABLE', name: 'waitBudget' },
    });
    expect(screen.getByText('Workflow input · resourceId')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pick from device' }));
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.change(screen.getByLabelText('waitMs variable name'), {
      target: { value: 'nextBudget' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saved(execute).bindings).toEqual({
      selector_id: { kind: 'WORKFLOW_INPUT', inputName: 'resourceId' },
      waitMs: { kind: 'FLOW_VARIABLE', name: 'nextBudget' },
    });
    await waitFor(() => expect(loadDevices).toHaveBeenCalled());
    expect(noCapture).not.toHaveBeenCalled();
  });
  it('applies only a valid picked resource ID to the draft, then saves the string', async () => {
    const { execute } = show({ selector_id: { kind: 'WORKFLOW_INPUT', inputName: 'resourceId' } });
    const element: InspectorNode = {
      nodeId: 'element',
      traversalIndex: 0,
      depth: 0,
      className: 'android.widget.TextView',
      resourceId: 'com.example:id/picked',
      text: 'Public fixture',
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
      enabled: true,
      clickable: true,
    };
    const snapshot: InspectorSnapshot = {
      snapshotId: 'public-snapshot',
      deviceId: 'controlled',
      capturedAt: '2026-12-03T00:00:00Z',
      screenshot: { width: 100, height: 100, mimeType: 'image/png', bytes: new Uint8Array() },
      screen: { width: 100, height: 100 },
      nodes: [element],
      warnings: [],
    };
    act(() =>
      useAndroidCaptureStore.setState({
        deviceId: 'controlled',
        snapshot,
        devices: [{ deviceId: 'controlled', status: 'device', usable: true }],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pick from device' }));
    const viewport = screen.getByRole('application');
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    });
    fireEvent.click(viewport, { clientX: 50, clientY: 50 });
    const apply = screen.getByRole('button', { name: 'Use this resource ID' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(apply);
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saved(execute).bindings.selector_id).toEqual({
      kind: 'LITERAL',
      value: 'com.example:id/picked',
    });
    expect(saved(execute).config).toEqual({});
    // Recapturing or choosing an element without an ID cannot apply a fake selector.
    cleanup();
    show({ selector_id: { kind: 'WORKFLOW_INPUT', inputName: 'resourceId' } });
    act(() =>
      useAndroidCaptureStore.setState({
        snapshot: { ...snapshot, nodes: [{ ...element, resourceId: undefined }] },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pick from device' }));
    const nextViewport = screen.getByRole('application');
    vi.spyOn(nextViewport, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    });
    fireEvent.click(nextViewport, { clientX: 50, clientY: 50 });
    expect(
      (screen.getByRole('button', { name: 'Use this resource ID' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await waitFor(() => expect(loadDevices).toHaveBeenCalled());
  });
});
