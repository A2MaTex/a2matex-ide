import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fixture from '../fixtures/dynamic-targeting-workflow.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { NodeConfigurationInspector } from '@presentation/features/workflow-editor/NodeConfigurationInspector';
import {
  CoordinateTargetCard,
  SelectorTargetCard,
} from '@presentation/features/android-inspector/CoordinatePicker';
import { useAndroidCaptureStore } from '@presentation/features/android-inspector/android-capture-store';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import {
  coordinateTargetSpec,
  selectorTargetSpec,
} from '@domain/android-inspector/coordinate-targets';
import type { InspectorSnapshot } from '@domain/android-inspector/android-inspector';

const catalog = toWorkflowNodeCatalog(
  fixture.catalog.map((node) => catalogNodeDefinitionSchema.parse(node)),
);
const workflow = workflowDocumentSchema.parse(fixture.editorGraph);
const node = workflow.nodes.find((entry) => entry.type === 'android.tap')!;
const definition = catalog.find((entry) => entry.type === node.type)!;
const originalCapture = useAndroidCaptureStore.getState();
const capture = vi.fn(async () => true);
const snapshot: InspectorSnapshot = {
  snapshotId: 'screen',
  deviceId: 'controlled-device',
  capturedAt: '2026-12-09T00:00:00.000Z',
  screenshot: { mimeType: 'image/png', width: 100, height: 200, bytes: new Uint8Array([1]) },
  screen: { width: 100, height: 200 },
  warnings: [],
  nodes: [
    {
      nodeId: 'button',
      traversalIndex: 0,
      depth: 0,
      className: 'android.widget.Button',
      resourceId: 'android:id/button1',
      text: 'Submit',
      bounds: { left: 10, top: 20, right: 80, bottom: 70 },
      clickable: true,
      enabled: true,
    },
  ],
};

beforeEach(() => {
  class ObjectURL extends URL {
    static createObjectURL = vi.fn(() => 'blob:test');
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', ObjectURL);
  capture.mockClear();
  useAndroidCaptureStore.setState({
    ...originalCapture,
    devices: [{ deviceId: snapshot.deviceId, status: 'device', usable: true }],
    listState: 'ready',
    deviceId: snapshot.deviceId,
    snapshot,
    capture,
    loadDevices: vi.fn(async () => {}),
  });
});
afterEach(() => {
  cleanup();
  useAndroidCaptureStore.setState(originalCapture, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function inspector(overrides: Partial<Parameters<typeof NodeConfigurationInspector>[0]> = {}) {
  const execute = vi.fn(() => true);
  const props = {
    catalog,
    workflow,
    workflowInputSchema: fixture.inputSchema,
    node,
    revision: 0,
    issues: [],
    execute,
    onDirtyChange: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<NodeConfigurationInspector {...props} />);
  return props;
}
function pickPoint() {
  const view = screen.getByRole('application');
  vi.spyOn(view, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 100,
    height: 200,
    right: 100,
    bottom: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  fireEvent.click(view, { clientX: 20, clientY: 30 });
}

describe('T27 inspector', () => {
  it('shows catalog sources and saves mixed references without turning them into literals', () => {
    const props = inspector();
    const source = screen.getByLabelText('Y value source');
    expect([...source.querySelectorAll('option')].map((option) => option.value)).toEqual([
      'LITERAL',
      'WORKFLOW_INPUT',
      'NODE_OUTPUT',
      'FLOW_VARIABLE',
      'GLOBAL_VARIABLE',
    ]);
    expect((screen.getByLabelText('x node output') as HTMLSelectElement).value).toBe(
      'producer\u0000durationMs',
    );
    expect(screen.getByText(/X: Node output · Delay · durationMs/)).toBeTruthy();
    fireEvent.change(source, { target: { value: 'GLOBAL_VARIABLE' } });
    fireEvent.change(screen.getByLabelText('y variable name'), { target: { value: 'newY' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          bindings: { x: node.bindings.x, y: { kind: 'GLOBAL_VARIABLE', name: 'newY' } },
        }),
      }),
      undefined,
    );
  });

  it('keeps unavailable references visible and blocks Save rather than selecting another producer', () => {
    const invalid = {
      ...node,
      bindings: { ...node.bindings, x: { kind: 'NODE_OUTPUT', nodeId: 'missing', field: 'x' } },
    };
    inspector({ node: invalid });
    expect(screen.getByRole('option', { name: 'Unavailable · missing · x' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.change(screen.getByLabelText('Y value source'), {
      target: { value: 'FLOW_VARIABLE' },
    });
    fireEvent.change(screen.getByLabelText('y variable name'), { target: { value: 'validName' } });
    expect(screen.getByText('x references an unavailable node output')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  });

  it('explicit picking replaces literals in the draft and Discard restores the references', () => {
    const props = inspector();
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recapture screen' }));
    expect(capture).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.execute).not.toHaveBeenCalled();
    expect(screen.getByLabelText('X value source')).toHaveProperty('value', 'NODE_OUTPUT');
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    pickPoint();
    fireEvent.click(screen.getByRole('button', { name: 'Use this point' }));
    expect(screen.getByLabelText('X value source')).toHaveProperty('value', 'LITERAL');
    expect(screen.getByLabelText('Y value source')).toHaveProperty('value', 'LITERAL');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('X value source')).toHaveProperty('value', 'NODE_OUTPUT');
    expect(screen.getByLabelText('Y value source')).toHaveProperty('value', 'WORKFLOW_INPUT');
    expect(props.execute).not.toHaveBeenCalled();
  });

  it('creates required integer run inputs and discards them with the node draft', () => {
    const props = inspector({
      workflowInputSchema: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
    });
    fireEvent.change(screen.getByLabelText('Y value source'), {
      target: { value: 'FLOW_VARIABLE' },
    });
    fireEvent.change(screen.getByLabelText('Y value source'), {
      target: { value: 'WORKFLOW_INPUT' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(props.execute).not.toHaveBeenCalled();
    expect(screen.getByText('Unavailable workflow input · tapY')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Y value source'), {
      target: { value: 'FLOW_VARIABLE' },
    });
    fireEvent.change(screen.getByLabelText('Y value source'), {
      target: { value: 'WORKFLOW_INPUT' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        properties: { y: expect.objectContaining({ type: 'integer' }) },
        required: ['y'],
      }),
    );
  });
});

it('keeps query wait omission and rejects an invalid literal edit without losing its error', () => {
  const read = catalog.find((entry) => entry.type === 'android.read_text')!;
  const check = {
    ...read,
    type: 'android.check_element',
    bindingInputs: {
      ...read.bindingInputs,
      waitMs: {
        name: 'waitMs',
        required: false,
        valueSchema: { type: 'integer' as const, minimum: 0, maximum: 300000, default: 0 },
        bindingKinds: { LITERAL: { fields: ['value'] } },
      },
    },
  };
  const checkNode = {
    ...node,
    type: check.type,
    config: {},
    bindings: { selector_id: { kind: 'LITERAL', value: 'android:id/button1' } },
  };
  const props = inspector({
    catalog: [...catalog, check],
    node: checkNode,
    workflow: {
      ...workflow,
      nodes: workflow.nodes.map((entry) => (entry.id === node.id ? checkNode : entry)),
    },
  });
  const wait = screen.getByLabelText('Wait up to (ms)');
  expect(wait).toHaveProperty('value', '');
  fireEvent.change(wait, { target: { value: '-1' } });
  expect(screen.getByText('Enter a whole number from 0 to 300000 ms.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  fireEvent.change(wait, { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(props.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        bindings: expect.objectContaining({ waitMs: { kind: 'LITERAL', value: 0 } }),
      }),
    }),
    undefined,
  );
});

describe('T27 picker source boundaries', () => {
  it('displays a mixed point without drawing an invented coordinate', () => {
    const inputs = bindingInputsFor(definition, node.config);
    const { container } = render(
      <CoordinateTargetCard
        nodeLabel="Tap"
        spec={coordinateTargetSpec(node.config.targetMode, inputs)!}
        bindingInputs={inputs}
        bindings={{
          x: { kind: 'LITERAL', value: 5 },
          y: { kind: 'FLOW_VARIABLE', name: 'position' },
        }}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByText('Coordinates from bindings')).toBeTruthy();
    expect(screen.getByText('X: 5; Y: Flow variable · position')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it('preserves a selector reference on Cancel and applies only an explicitly selected resource ID', () => {
    const inputs = bindingInputsFor(definition, { targetMode: 'SELECTOR_ID' });
    const onApply = vi.fn();
    render(
      <SelectorTargetCard
        nodeLabel="Tap"
        spec={selectorTargetSpec('SELECTOR_ID', inputs)!}
        bindingInputs={inputs}
        bindings={{ selector_id: { kind: 'WORKFLOW_INPUT', inputName: 'resource' } }}
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pick from device' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pick from device' }));
    pickPoint();
    fireEvent.click(screen.getByRole('button', { name: 'Use this resource ID' }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith('android:id/button1');
  });
});
