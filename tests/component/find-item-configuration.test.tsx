import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fixture from '../fixtures/find-item-workflow.json';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { NodeConfigurationInspector } from '@presentation/features/workflow-editor/NodeConfigurationInspector';
import { useAndroidCaptureStore } from '@presentation/features/android-inspector/android-capture-store';
import type { WorkflowNode } from '@domain/project/project';

const sourceLabels: Record<string, string> = {
  LITERAL: 'Literal',
  WORKFLOW_INPUT: 'Workflow input',
  NODE_OUTPUT: 'Node output',
  FLOW_VARIABLE: 'Flow variable',
  GLOBAL_VARIABLE: 'Run-group variable',
};
function selectSource(control: HTMLElement, value: string) {
  fireEvent.click(control);
  fireEvent.click(
    within(screen.getByRole('listbox')).getByRole('option', {
      name: sourceLabels[value],
      exact: true,
    }),
  );
}
function expectSourceChoices(control: HTMLElement) {
  fireEvent.click(control);
  expect(
    within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(Object.values(sourceLabels));
  fireEvent.keyDown(control, { key: 'Escape' });
}

const catalog = toWorkflowNodeCatalog(
  parseNodeCatalogResponse({
    data: { catalogHash: 'a'.repeat(64), nodes: fixture.catalog },
    statusCode: 200,
  }).nodes,
);
const workflow = workflowDocumentSchema.parse(fixture.editorGraph);
const node = workflow.nodes.find((n) => n.type === 'android.find_item')!;
const captureState = useAndroidCaptureStore.getState();
beforeEach(() => {
  useAndroidCaptureStore.setState({
    ...captureState,
    listState: 'ready',
    devices: [],
    snapshot: null,
  });
});
afterEach(() => {
  cleanup();
  useAndroidCaptureStore.setState(captureState, true);
  vi.restoreAllMocks();
});
function inspector(overrides: Partial<Parameters<typeof NodeConfigurationInspector>[0]> = {}) {
  const props = {
    catalog,
    workflow,
    node,
    workflowInputSchema: fixture.inputSchema,
    revision: 0,
    issues: [],
    execute: vi.fn(() => true),
    onDirtyChange: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  return { ...render(<NodeConfigurationInspector {...props} />), props };
}
describe('T31 simple Find authoring', () => {
  it('shows both static inputs, five sources and all defaults in one collapsed section', () => {
    const ui = inspector();
    const advanced = screen.getByText('Advanced search').closest('details')!;
    expect(advanced.open).toBe(false);
    for (const label of ['Container resource ID', 'Keyword']) {
      expectSourceChoices(screen.getByLabelText(`${label} value source`));
    }
    for (const [label, value] of Object.entries({
      Direction: 'DOWN',
      'Maximum scrolls': '5',
      'Search timeout': '30000',
      Distance: '100',
      'Swipe duration': '500',
      'Delay after scroll': '1000',
    })) {
      const field = screen.getByLabelText(label);
      expect(field).toHaveProperty('value', value);
      expect(advanced.contains(field)).toBe(true);
    }
    expect(screen.queryByText('Custom gesture area')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Build selector' })).toBeNull();
    const outputs = screen.getByRole('table', { name: 'Find Item output fields' });
    for (const field of [
      'x',
      'y',
      'left',
      'top',
      'right',
      'bottom',
      'text',
      'contentDescription',
    ]) {
      expect(within(outputs).getByText(field, { selector: 'code' })).toBeTruthy();
    }
    expect(within(outputs).getByText(/Center point.*Tap \/ Long Press/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Find Item outputs help' }));
    expect(screen.getByRole('tooltip').textContent).toContain('choose Absolute Pixels');
    expect(screen.getByRole('tooltip').textContent).toContain(
      "X to this node's x output and Y to its y output",
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    selectSource(screen.getByLabelText('Keyword value source'), 'GLOBAL_VARIABLE');
    fireEvent.change(screen.getByLabelText('keyword variable name'), {
      target: { value: 'desiredTitle' },
    });
    fireEvent.change(screen.getByLabelText('Match'), { target: { value: 'EQ' } });
    fireEvent.change(screen.getByLabelText('Maximum scrolls'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          config: { match: 'EQ', search: { ...(node.config.search as object), maxScrolls: 0 } },
          bindings: {
            ...node.bindings,
            keyword: { kind: 'GLOBAL_VARIABLE', name: 'desiredTitle' },
          },
        }),
      }),
      undefined,
    );
  });
  it('keeps invalid numeric edits and zero values instead of coercing or defaulting', () => {
    const ui = inspector();
    fireEvent.change(screen.getByLabelText('Maximum scrolls'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(screen.getByText('Advanced search').closest('details')).toHaveProperty('open', true);
    fireEvent.change(screen.getByLabelText('Maximum scrolls'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Delay after scroll'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          config: {
            ...node.config,
            search: { ...(node.config.search as object), maxScrolls: 0, settleMs: 0 },
          },
        }),
      }),
      undefined,
    );
  });
  it('uses the shared picker and closes it without changing the binding on Cancel or revision change', () => {
    const ui = inspector();
    fireEvent.click(screen.getByRole('button', { name: 'Re-pick' }));
    expect(screen.getByRole('dialog', { name: 'Pick container · Find Item' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(ui.props.execute).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Re-pick' }));
    ui.rerender(<NodeConfigurationInspector {...ui.props} revision={1} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(ui.props.execute).not.toHaveBeenCalled();
  });
  it('creates workflow inputs in the node draft and discards or saves them together', () => {
    const literalNode: WorkflowNode = {
      ...node,
      bindings: { ...node.bindings, keyword: { kind: 'LITERAL', value: 'Phiếu A' } },
    };
    const emptySchema = {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    };
    const ui = inspector({ node: literalNode, workflowInputSchema: emptySchema });
    selectSource(screen.getByLabelText('Keyword value source'), 'WORKFLOW_INPUT');
    expect(screen.getByLabelText('keyword workflow input')).toHaveProperty('value', 'keyword');
    expect(ui.props.execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Keyword value source').textContent).toBe(sourceLabels.LITERAL);
    selectSource(screen.getByLabelText('Keyword value source'), 'WORKFLOW_INPUT');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          bindings: expect.objectContaining({
            keyword: { kind: 'WORKFLOW_INPUT', inputName: 'keyword' },
          }),
        }),
      }),
      {
        type: 'object',
        properties: { keyword: { type: 'string', minLength: 1 } },
        required: ['keyword'],
        additionalProperties: false,
      },
    );
  });
  it('requires explicit old-shape reconfiguration and Discard restores it', () => {
    const old = {
      ...node,
      config: { matchPolicy: 'FIRST', container: { steps: [] } },
      bindings: { title: { kind: 'LITERAL', value: 'old' } },
    };
    const ui = inspector({ node: old });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Reconfigure Find Item' }));
    expect(screen.getByLabelText('Match')).toHaveProperty('value', 'CONTAINS');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('button', { name: 'Reconfigure Find Item' })).toBeTruthy();
    expect(ui.props.node!.bindings).toEqual(old.bindings);
    expect(ui.props.execute).not.toHaveBeenCalled();
  });
  it('offers explicit partial initialization without overwriting zeroes and preserves the saved source', () => {
    const saved = { ...node, config: { match: 'EQ', search: { maxScrolls: 0, settleMs: 0 } } };
    const ui = inspector({ node: saved });
    fireEvent.click(screen.getByRole('button', { name: 'Initialize missing settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          config: {
            match: 'EQ',
            search: {
              direction: 'DOWN',
              maxScrolls: 0,
              searchTimeoutMs: 30000,
              distancePercent: 100,
              durationMs: 500,
              settleMs: 0,
            },
          },
          bindings: node.bindings,
        }),
      }),
      undefined,
    );
    expect(saved.config.search).toEqual({ maxScrolls: 0, settleMs: 0 });
  });
  it('offers Find x/y to Tap and Long Press only on a successful producer path', () => {
    for (const type of ['android.tap', 'android.long_press']) {
      const action = workflow.nodes.find((n) => n.type === type)!;
      const ui = inspector({ node: action });
      const output = screen.getByLabelText('x node output');
      fireEvent.focus(output);
      expect(
        within(screen.getByRole('listbox', { name: 'Node outputs' })).getByRole('option', {
          name: 'Find Item · x',
        }),
      ).toBeTruthy();
      fireEvent.keyDown(output, { key: 'Escape' });
      const bypass = {
        ...workflow,
        edges: [
          ...workflow.edges,
          { id: 'bypass', sourceNodeId: node.id, sourcePort: 'error', targetNodeId: action.id },
        ],
      };
      ui.rerender(<NodeConfigurationInspector {...ui.props} workflow={bypass} />);
      expect(screen.getByLabelText('x node output')).toHaveProperty('value', '');
      expect(screen.queryByRole('option', { name: /Unavailable/ })).toBeNull();
      expect(
        within(
          screen.getByLabelText('x node output').closest('.binding-field') as HTMLElement,
        ).getByText('This output is no longer available. Select another node and output.'),
      ).toBeTruthy();
      ui.unmount();
    }
  });
});
