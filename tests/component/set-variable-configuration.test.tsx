import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fixture from '../fixtures/set-variable-operations-parity.json';
import rawDefinition from '../fixtures/set-variable-definition.json';
import targeting from '../fixtures/dynamic-targeting-workflow.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { newSetVariableValues } from '@domain/workflow/set-variable';
import { NodeConfigurationInspector } from '@presentation/features/workflow-editor/NodeConfigurationInspector';

const catalog = toWorkflowNodeCatalog([
  ...catalogNodeDefinitionSchema
    .array()
    .parse(targeting.catalog)
    .filter((node) => node.type !== rawDefinition.type),
  ...parseNodeCatalogResponse({
    statusCode: 200,
    data: { catalogHash: 'a'.repeat(64), nodes: [rawDefinition] },
  }).nodes,
]);
const workflow = workflowDocumentSchema.parse(fixture.editorGraph);
const calculation = workflow.nodes.find((node) => node.id === 'set')!;
const assignment = {
  ...calculation,
  ...newSetVariableValues(),
  config: { ...newSetVariableValues().config, name: 'iteration' },
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function inspector(overrides: Partial<Parameters<typeof NodeConfigurationInspector>[0]> = {}) {
  const props = {
    catalog,
    workflow,
    node: assignment,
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
const chooseMode = (value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name: 'Operation', exact: true }), {
    target: { value },
  });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));

describe('T56 Set Variable inspector', () => {
  it('edits four modes, preserves private drafts, and commits only the active configuration', () => {
    const ui = inspector();
    expect(screen.getByRole('combobox', { name: 'Operation', exact: true })).toHaveProperty(
      'value',
      'ASSIGN',
    );
    expect(screen.getByRole('textbox', { name: 'value value' })).toHaveProperty('value', '');
    fireEvent.change(screen.getByRole('textbox', { name: 'value value' }), {
      target: { value: '12.5' },
    });
    chooseMode('CONVERT');
    expect(screen.getByRole('textbox', { name: 'value value' })).toHaveProperty('value', '12.5');
    expect(screen.getByRole('combobox', { name: 'Convert to' })).toHaveProperty('value', 'number');
    fireEvent.change(screen.getByRole('combobox', { name: 'Convert to' }), {
      target: { value: 'boolean' },
    });
    chooseMode('ASSIGN');
    fireEvent.change(screen.getByRole('textbox', { name: 'value value' }), {
      target: { value: '42' },
    });
    chooseMode('BUILD_TEXT');
    chooseMode('CONVERT');
    expect(screen.getByRole('textbox', { name: 'value value' })).toHaveProperty('value', '42');
    chooseMode('CALCULATE');
    fireEvent.change(screen.getByRole('spinbutton', { name: /Start with/ }), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add value' }));
    expect(screen.getAllByRole('group', { name: /Calculation step/ })).toHaveLength(2);
    chooseMode('BUILD_TEXT');
    fireEvent.change(screen.getByRole('textbox', { name: 'part1 value' }), {
      target: { value: 'Total: ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add part' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'part2 literal type' }), {
      target: { value: 'boolean' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move part 2 up' }));
    expect(screen.getByLabelText('Operation order').textContent).toBe('false + "Total: "');
    chooseMode('CALCULATE');
    expect(screen.getByRole('spinbutton', { name: /Start with/ })).toHaveProperty('value', '3');
    expect(screen.getAllByRole('group', { name: /Calculation step/ })).toHaveLength(2);
    chooseMode('CONVERT');
    expect(screen.getByRole('combobox', { name: 'Convert to' })).toHaveProperty('value', 'boolean');
    chooseMode('BUILD_TEXT');
    save();
    expect(ui.props.execute).toHaveBeenCalledTimes(1);
    const payload = ui.props.execute.mock.calls[0]![0].payload;
    expect(payload).toMatchObject({
      config: {
        name: 'iteration',
        scope: 'FLOW',
        operation: 'BUILD_TEXT',
        parts: [{ inputKey: 'part2' }, { inputKey: 'part1' }],
      },
      bindings: {
        part1: { kind: 'LITERAL', value: 'Total: ' },
        part2: { kind: 'LITERAL', value: false },
      },
    });
    expect(payload.config).not.toHaveProperty('steps');
    expect(payload.bindings).not.toHaveProperty('value');
  });
  it('keeps ordered operators and bindings stable, supports self-variable updates and typed references', () => {
    const ui = inspector({ node: calculation });
    fireEvent.click(screen.getByRole('button', { name: 'Move step 1 down' }));
    expect(
      within(screen.getByRole('group', { name: 'Calculation step 2' })).getByRole('combobox', {
        name: 'Step 2 operator',
      }),
    ).toHaveProperty('value', 'ADD');
    fireEvent.click(screen.getByRole('button', { name: 'Remove step 2' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Start with value source' }));
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Literal', 'Workflow input', 'Node output', 'Flow variable', 'Run-group variable']);
    fireEvent.click(screen.getByRole('option', { name: 'Flow variable', exact: true }));
    const variable = screen.getByRole('combobox', { name: 'initial variable name' });
    fireEvent.change(variable, { target: { value: 'total' } });
    fireEvent.keyDown(variable, { key: 'Enter' });
    save();
    expect(ui.props.execute).toHaveBeenCalledTimes(1);
    const payload = ui.props.execute.mock.calls[0]![0].payload;
    expect(payload.bindings.initial).toEqual({ kind: 'FLOW_VARIABLE', name: 'total' });
    expect(payload.bindings).not.toHaveProperty('price');
    expect(payload.config.steps).toEqual([
      { operator: 'MULTIPLY', inputKey: 'quantity' },
      { operator: 'SUBTRACT', inputKey: 'discount' },
      { operator: 'ADD', inputKey: 'offset' },
    ]);
  });
  it('preserves legacy omission on Save, resets on Discard and freezes stale drafts', () => {
    const legacy = { ...assignment, config: { name: 'old', scope: 'FLOW' } };
    const ui = inspector({ node: legacy });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name', exact: true }), {
      target: { value: 'renamed' },
    });
    save();
    expect(ui.props.execute.mock.calls[0]![0].payload.config).toEqual({
      name: 'renamed',
      scope: 'FLOW',
    });
    chooseMode('BUILD_TEXT');
    fireEvent.change(screen.getByRole('textbox', { name: 'part1 value' }), {
      target: { value: 'private draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    chooseMode('BUILD_TEXT');
    expect(screen.getByRole('textbox', { name: 'part1 value' })).toHaveProperty('value', '');
    fireEvent.change(screen.getByRole('textbox', { name: 'part1 value' }), {
      target: { value: 'keep on conflict' },
    });
    ui.rerender(<NodeConfigurationInspector {...ui.props} revision={1} />);
    expect(screen.getByRole('textbox', { name: 'part1 value' })).toHaveProperty(
      'value',
      'keep on conflict',
    );
    expect(screen.getByRole('textbox', { name: 'part1 value' }).matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
  });
  it('stages a new typed workflow input with the configuration and rejects an incompatible saved reference', () => {
    const emptySchema = {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    };
    const ui = inspector({ workflowInputSchema: emptySchema });
    chooseMode('CALCULATE');
    fireEvent.click(screen.getByRole('combobox', { name: 'Start with value source' }));
    fireEvent.click(screen.getByRole('option', { name: 'Workflow input', exact: true }));
    expect(ui.props.execute).not.toHaveBeenCalled();
    expect(emptySchema.properties).toEqual({});
    save();
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          bindings: {
            initial: { kind: 'WORKFLOW_INPUT', inputName: 'initial' },
            operand1: { kind: 'LITERAL', value: 0 },
          },
        }),
      }),
      expect.objectContaining({
        properties: { initial: expect.objectContaining({ type: 'number' }) },
      }),
    );
    cleanup();
    const invalid = {
      ...calculation,
      bindings: {
        ...calculation.bindings,
        initial: { kind: 'WORKFLOW_INPUT', inputName: 'numericText' },
      },
    };
    inspector({ node: invalid });
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    expect(
      screen.getByText('The saved workflow input is unavailable. Select another workflow input.'),
    ).toBeTruthy();
  });
  it('retains and freezes a dirty operation when catalog refresh removes its operation metadata', () => {
    const ui = inspector({ node: calculation });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name', exact: true }), {
      target: { value: 'changed' },
    });
    const oldCatalog = catalog.map((definition) =>
      definition.type === calculation.type ? { ...definition, setVariable: undefined } : definition,
    );
    ui.rerender(<NodeConfigurationInspector {...ui.props} catalog={oldCatalog} />);
    expect(screen.getAllByRole('group', { name: /Calculation step/ })).toHaveLength(4);
    expect(
      screen.getByRole('combobox', { name: 'Operation', exact: true }).matches(':disabled'),
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    expect(ui.props.execute).not.toHaveBeenCalled();
  });
  it('requires explicit repair of malformed saved operations without mutating the saved node', () => {
    const malformed = {
      ...assignment,
      config: { name: 'broken', scope: 'FLOW', operation: 'CALCULATE', steps: [] },
    };
    const before = structuredClone(malformed);
    const ui = inspector({ node: malformed });
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Configure operation' }));
    expect(screen.getByRole('combobox', { name: 'Operation', exact: true })).toHaveProperty(
      'value',
      'ASSIGN',
    );
    save();
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          config: { name: 'broken', scope: 'FLOW', operation: 'ASSIGN' },
        }),
      }),
      undefined,
    );
    expect(malformed).toEqual(before);
  });
});
