import { validateWorkflow } from '@domain/workflow/workflow-validator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { BindingSourceSelect } from '@presentation/features/workflow-editor/BindingSourceSelect';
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
import {
  createNodeConfigurationDraft,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import {
  coordinateTargetSpec,
  selectorTargetSpec,
} from '@domain/android-inspector/coordinate-targets';
import type { InspectorSnapshot } from '@domain/android-inspector/android-inspector';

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
    expectSourceChoices(source);
    expect(screen.getByLabelText('x node output')).toHaveProperty('value', 'Delay · durationMs');
    expect(screen.getByText(/X: Node output · Delay · durationMs/)).toBeTruthy();
    selectSource(source, 'NODE_OUTPUT');
    const output = screen.getByLabelText('y node output');
    expect(output).toHaveProperty('value', '');
    expect(screen.queryByRole('option', { name: /Unavailable/ })).toBeNull();
    expect(screen.queryByText(/Saved output/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.focus(output);
    fireEvent.click(
      within(screen.getByRole('listbox', { name: 'Node outputs' })).getByRole('option', {
        name: 'Delay · durationMs',
      }),
    );
    expect(output).toHaveProperty('value', 'Delay · durationMs');

    selectSource(source, 'GLOBAL_VARIABLE');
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
    expect(screen.getByLabelText('x node output')).toHaveProperty('value', '');
    expect(screen.queryByRole('option', { name: /Unavailable/ })).toBeNull();
    expect(
      screen.getByText('This output is no longer available. Select another node and output.'),
    ).toBeTruthy();
    selectSource(screen.getByLabelText('Y value source'), 'FLOW_VARIABLE');
    fireEvent.change(screen.getByLabelText('y variable name'), { target: { value: 'validName' } });
    expect(screen.getByText('Select an available output from an earlier node.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  });

  it('explicit picking replaces literals in the draft and Discard restores the references', () => {
    const props = inspector();
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recapture screen' }));
    expect(capture).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.execute).not.toHaveBeenCalled();
    expect(screen.getByLabelText('X value source').textContent).toBe(sourceLabels.NODE_OUTPUT);
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    pickPoint();
    fireEvent.click(screen.getByRole('button', { name: 'Use this point' }));
    expect(screen.getByLabelText('X value source').textContent).toBe(sourceLabels.LITERAL);
    expect(screen.getByLabelText('Y value source').textContent).toBe(sourceLabels.LITERAL);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('X value source').textContent).toBe(sourceLabels.NODE_OUTPUT);
    expect(screen.getByLabelText('Y value source').textContent).toBe(sourceLabels.WORKFLOW_INPUT);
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
    selectSource(screen.getByLabelText('Y value source'), 'FLOW_VARIABLE');
    selectSource(screen.getByLabelText('Y value source'), 'WORKFLOW_INPUT');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(props.execute).not.toHaveBeenCalled();
    expect(
      screen.getByText('The saved workflow input is unavailable. Select another workflow input.'),
    ).toBeTruthy();
    selectSource(screen.getByLabelText('Y value source'), 'FLOW_VARIABLE');
    selectSource(screen.getByLabelText('Y value source'), 'WORKFLOW_INPUT');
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
        bindingKinds: {
          LITERAL: { fields: ['value'] },
          WORKFLOW_INPUT: { fields: ['inputName'] },
          NODE_OUTPUT: { fields: ['nodeId', 'field'] },
          FLOW_VARIABLE: { fields: ['name'] },
          GLOBAL_VARIABLE: { fields: ['name'] },
        },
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
  let wait = screen.getByLabelText('Wait up to (ms)');
  expect(wait).toHaveProperty('value', '0');
  const source = screen.getByLabelText('Wait up to (ms) value source');
  expect(source.textContent).toBe(sourceLabels.LITERAL);
  expectSourceChoices(source);
  expect(props.execute).not.toHaveBeenCalled();
  // Saving a separate field must not materialize the displayed default.
  fireEvent.change(screen.getByLabelText('Resource ID'), { target: { value: 'homeLazyColumn' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(vi.mocked(props.execute).mock.calls[0][0].payload.bindings).not.toHaveProperty('waitMs');
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  selectSource(source, 'FLOW_VARIABLE');
  fireEvent.change(screen.getByLabelText('waitMs variable name'), {
    target: { value: 'waitBudget' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(vi.mocked(props.execute).mock.calls[1][0].payload.bindings.waitMs).toEqual({
    kind: 'FLOW_VARIABLE',
    name: 'waitBudget',
  });
  selectSource(source, 'LITERAL');
  wait = screen.getByLabelText('Wait up to (ms)');
  expect(wait).toHaveProperty('value', '0');
  vi.mocked(props.execute).mockClear();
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

  it('preserves Cancel and accepts exact resource IDs for every selector node', () => {
    for (const type of [
      'android.tap',
      'android.long_press',
      'android.read_text',
      'android.check_element',
      'android.find_item',
    ]) {
      const query = type === 'android.read_text' || type === 'android.check_element';
      const base = catalog.find(
        (d) =>
          d.type ===
          (query ? 'android.read_text' : type === 'android.find_item' ? 'android.tap' : type),
      )!;
      const inputs =
        type === 'android.find_item'
          ? {
              containerResourceId: {
                ...bindingInputsFor(base, { targetMode: 'SELECTOR_ID' }).selector_id,
                name: 'containerResourceId',
              },
            }
          : bindingInputsFor(base, { targetMode: 'SELECTOR_ID' });
      const field = type === 'android.find_item' ? 'containerResourceId' : 'selector_id';
      for (const resourceId of ['android:id/button1', 'homeLazyColumn', '  Tiếng Việt 🐱  ']) {
        useAndroidCaptureStore.setState({
          snapshot: {
            ...snapshot,
            snapshotId: `${type}:${resourceId}`,
            nodes: snapshot.nodes.map((n) => ({ ...n, resourceId })),
          },
        });
        const onApply = vi.fn();
        const ui = render(
          <SelectorTargetCard
            nodeLabel={type}
            spec={selectorTargetSpec('SELECTOR_ID', inputs, type)!}
            bindingInputs={inputs}
            bindings={{ [field]: { kind: 'WORKFLOW_INPUT', inputName: 'resource' } }}
            onApply={onApply}
          />,
        );
        fireEvent.click(
          screen.getByRole('button', {
            name: type === 'android.find_item' ? 'Pick on device' : 'Pick from device',
          }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onApply).not.toHaveBeenCalled();
        fireEvent.click(
          screen.getByRole('button', {
            name: type === 'android.find_item' ? 'Pick on device' : 'Pick from device',
          }),
        );
        pickPoint();
        fireEvent.click(
          screen.getByRole('button', {
            name: type === 'android.find_item' ? 'Use this container' : 'Use this resource ID',
          }),
        );
        expect(onApply).toHaveBeenCalledExactlyOnceWith(resourceId);
        ui.unmount();
      }
    }
  });
});

it('keeps the source menu inside the viewport and supports keyboard/dismissal without changing values', () => {
  const onChange = vi.fn();
  const options = Object.entries(sourceLabels).map(([value, label]) => ({ value, label }));
  const ui = render(
    <BindingSourceSelect
      id="edge-source"
      label="Y value source"
      value="LITERAL"
      options={options}
      onChange={onChange}
    />,
  );
  const trigger = screen.getByRole('combobox', { name: 'Y value source' });
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
    left: window.innerWidth - 80,
    right: window.innerWidth - 4,
    top: 100,
    bottom: 124,
    width: 76,
    height: 24,
    x: window.innerWidth - 80,
    y: 100,
    toJSON: () => ({}),
  });
  trigger.focus();
  fireEvent.click(trigger);
  let menu = screen.getByRole('listbox');
  expect(menu.parentElement).toBe(document.body);
  expect(
    Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width),
  ).toBeLessThanOrEqual(window.innerWidth - 8);
  expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8);
  fireEvent.keyDown(trigger, { key: 'End' });
  expect(screen.getByRole('option', { name: 'Run-group variable' }).id).toBe(
    trigger.getAttribute('aria-activedescendant'),
  );
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledExactlyOnceWith('GLOBAL_VARIABLE');
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
  onChange.mockClear();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledExactlyOnceWith('WORKFLOW_INPUT');
  onChange.mockClear();
  for (const key of ['Escape', 'Tab']) {
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key });
    expect(screen.queryByRole('listbox')).toBeNull();
  }
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.scroll(window);
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(trigger);
  fireEvent(window, new Event('resize'));
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  vi.mocked(trigger.getBoundingClientRect).mockReturnValue({
    left: 0,
    right: 76,
    top: window.innerHeight - 30,
    bottom: window.innerHeight - 6,
    width: 76,
    height: 24,
    x: 0,
    y: window.innerHeight - 30,
    toJSON: () => ({}),
  });
  fireEvent.click(trigger);
  menu = screen.getByRole('listbox');
  expect(Number.parseFloat(menu.style.top)).toBeLessThan(window.innerHeight - 30);
  expect(Number.parseFloat(menu.style.left)).toBe(8);
  expect(onChange).not.toHaveBeenCalled();
  ui.unmount();
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('shows readable Switch errors for every source and names invalid branches without exposing UUIDs', () => {
  const ruleId = '11cb2441-1750-4f09-a26b-379667eb36ad';
  const valueInput = {
    name: 'value',
    required: true,
    bindingKinds: {
      LITERAL: {
        fields: ['value'],
        literalTypes: ['string', 'number', 'boolean'] as ('string' | 'number' | 'boolean')[],
      },
      WORKFLOW_INPUT: { fields: ['inputName'] },
      NODE_OUTPUT: { fields: ['nodeId', 'field'] },
      FLOW_VARIABLE: { fields: ['name'] },
      GLOBAL_VARIABLE: { fields: ['name'] },
    },
  };
  const switchDefinition = {
    ...catalog.find((entry) => entry.type === 'flow.delay')!,
    type: 'flow.switch',
    displayName: 'Switch',
    runtimeHandler: 'flow.switch',
    configSchema: {
      type: 'object' as const,
      properties: {},
      required: [],
      additionalProperties: false as const,
    },
    instanceInputSchema: {
      type: 'object' as const,
      properties: {},
      required: [],
      additionalProperties: false as const,
    },
    bindingInputs: { value: valueInput },
    outputPortKeys: ['default', 'error'],
    dynamicOutputPortKeysFromRules: true,
    switch: {
      minimumRules: 1,
      maximumRules: 10,
      operators: [
        {
          value: 'EQ',
          supportedTypes: ['string', 'number', 'boolean'] as ('string' | 'number' | 'boolean')[],
          operandCount: 1 as const,
        },
        { value: 'IS_EMPTY', supportedTypes: ['string'] as 'string'[], operandCount: 0 as const },
      ],
      operand: valueInput,
    },
  };
  const switchNode = {
    ...node,
    type: 'flow.switch',
    config: { rules: [{ id: ruleId, operator: 'EQ' }] },
    bindings: {
      value: { kind: 'LITERAL', value: 'BOOKMEDI' },
      [ruleId]: { kind: 'WORKFLOW_INPUT', inputName: '' },
    },
  };
  const ui = inspector({
    node: switchNode,
    catalog: [...catalog, switchDefinition],
    workflow: {
      ...workflow,
      nodes: workflow.nodes.map((n) => (n.id === node.id ? switchNode : n)),
    },
    workflowInputSchema: {
      type: 'object',
      properties: { shopName: { type: 'string' } },
      required: ['shopName'],
      additionalProperties: false,
    },
  });
  expect(screen.getByText('Select a workflow input.')).toBeTruthy();
  const workflowIssues = validateWorkflow(
    {
      ...workflow,
      nodes: workflow.nodes.map((entry) => (entry.id === node.id ? switchNode : entry)),
    },
    [...catalog, switchDefinition],
    [],
    fixture.inputSchema,
  );
  expect(
    workflowIssues.some((issue) => issue.message === 'Branch 1: connect exactly one next node.'),
  ).toBe(true);
  expect(workflowIssues.map((issue) => issue.message).join(' ')).not.toContain(ruleId);
  expect(screen.getByRole('region', { name: 'Node configuration' }).textContent).not.toContain(
    ruleId,
  );
  expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  const draft = createNodeConfigurationDraft(switchNode, 0, switchDefinition);
  draft.bindings[ruleId] = { kind: 'LITERAL', value: 5 };
  let issues = validateNodeConfigurationDraft(draft, switchDefinition);
  expect(issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: ruleId,
        message: 'Branch 1: Compare with must have the same value type as Value to compare.',
      }),
    ]),
  );
  draft.config.rules = [{ id: ruleId, operator: 'UNKNOWN' }];
  issues = validateNodeConfigurationDraft(draft, switchDefinition);
  expect(issues.map((issue) => issue.message).join(' ')).not.toContain(ruleId);
  expect(issues.some((issue) => issue.message === 'Branch 1: choose a supported condition.')).toBe(
    true,
  );
  draft.config.rules = [{ id: ruleId, operator: 'IS_EMPTY' }];
  expect(validateNodeConfigurationDraft(draft, switchDefinition)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: ruleId,
        message:
          'Branch 1: this condition does not use a comparison value. Remove its saved value.',
      }),
    ]),
  );
  fireEvent.focus(screen.getByLabelText('Compare with workflow input'));
  fireEvent.click(
    within(screen.getByRole('listbox', { name: 'Workflow inputs' })).getByRole('option', {
      name: 'shopName',
    }),
  );
  expect(screen.queryByText('Select a workflow input.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(ui.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        bindings: expect.objectContaining({
          [ruleId]: { kind: 'WORKFLOW_INPUT', inputName: 'shopName' },
        }),
      }),
    }),
    undefined,
  );
});
