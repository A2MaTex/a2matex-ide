import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fixtureText from '../fixtures/save-report-parity.json?raw';
import type Fixture from '../fixtures/save-report-parity.json';
import targeting from '../fixtures/dynamic-targeting-workflow.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { newSaveReportValues } from '@domain/workflow/save-report';
import { SAVE_REPORT_COLUMNS_MESSAGE } from '@domain/workflow/save-report.constants';
import { NodeConfigurationInspector } from '@presentation/features/workflow-editor/NodeConfigurationInspector';
import { BindingReferenceField } from '@presentation/features/workflow-editor/BindingReferenceField';
import { CallApiRequestDialog } from '@presentation/features/workflow-editor/CallApiRequestDialog';
import { createNodeConfigurationDraft } from '@domain/workflow/node-configuration-draft';
import { newCallApiConfig } from '@domain/workflow/call-api';
import httpFixture from '../fixtures/call-api-parity.json';
import { useState } from 'react';

const fixture: typeof Fixture = JSON.parse(fixtureText);
const catalog = toWorkflowNodeCatalog([
  ...catalogNodeDefinitionSchema.array().parse(targeting.catalog),
  ...parseNodeCatalogResponse({
    statusCode: 200,
    data: { catalogHash: 'a'.repeat(64), nodes: [fixture.definition] },
  }).nodes,
]);
const workflow = workflowDocumentSchema.parse(fixture.editorGraph);
const node = workflow.nodes.find((node) => node.id === 'report')!;
afterEach(() => {
  cleanup();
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
const row = (index: number) => within(screen.getByRole('group', { name: `Report field ${index}` }));

describe('Shared reference UI', () => {
  it('searches workflow inputs without committing search text, then saves only the chosen input', () => {
    const schema = {
      ...fixture.inputSchema,
      properties: { ...fixture.inputSchema.properties, alternateProduct: { type: 'string' } },
      required: [...fixture.inputSchema.required, 'alternateProduct'],
    };
    const ui = inspector({ workflowInputSchema: schema });
    const input = screen.getByRole('combobox', { name: 'value1 workflow input' });
    expect(input).toHaveProperty('value', 'productName');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'does-not-exist' } });
    expect(screen.getByText('No matching workflow inputs.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveProperty('value', 'productName');
    expect(ui.props.execute).not.toHaveBeenCalled();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'alternate' } });
    const menu = screen.getByRole('listbox', { name: 'Workflow inputs' });
    expect(
      within(menu)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['alternateProduct']);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveProperty('value', 'alternateProduct');
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          bindings: expect.objectContaining({
            value1: { kind: 'WORKFLOW_INPUT', inputName: 'alternateProduct' },
          }),
        }),
      }),
      undefined,
    );
  });

  it('searches eligible node names/output fields, preserves the binding on Tab, and selects exact IDs', () => {
    const delay = workflow.nodes.find((entry) => entry.id === 'delay')!;
    const extra = {
      ...delay,
      id: 'second-delay',
      editor: { ...delay.editor, name: 'Second Delay' },
    };
    const graph = {
      ...workflow,
      nodes: [...workflow.nodes, extra],
      edges: [
        ...workflow.edges.filter((edge) => edge.sourceNodeId !== 'delay'),
        { id: 'to-second', sourceNodeId: 'delay', sourcePort: 'success', targetNodeId: extra.id },
        {
          id: 'second-to-report',
          sourceNodeId: extra.id,
          sourcePort: 'success',
          targetNodeId: node.id,
        },
      ],
    };
    const ui = inspector({ workflow: graph });
    const input = screen.getByRole('combobox', { name: 'value4 node output' });
    expect(input).toHaveProperty('value', 'Delay · durationMs');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'durationMs' } });
    expect(
      within(screen.getByRole('listbox', { name: 'Node outputs' })).getAllByRole('option'),
    ).toHaveLength(2);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input).toHaveProperty('value', 'Delay · durationMs');
    expect(ui.props.execute).not.toHaveBeenCalled();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Second' } });
    fireEvent.click(
      within(screen.getByRole('listbox', { name: 'Node outputs' })).getByRole('option', {
        name: 'Second Delay · durationMs',
      }),
    );
    expect(input).toHaveProperty('value', 'Second Delay · durationMs');
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          bindings: expect.objectContaining({
            value4: { kind: 'NODE_OUTPUT', nodeId: extra.id, field: 'durationMs' },
          }),
        }),
      }),
      undefined,
    );
  });

  it('opens selection-only menus above the screen edge and restores the selected label on blur', () => {
    const onChange = vi.fn();
    render(
      <BindingReferenceField
        id="selection-test"
        label="Node output"
        menuLabel="Node outputs"
        value="node-a/output"
        options={[{ value: 'node-a/output', label: 'Capture · artifactId' }]}
        invalid={false}
        placeholder="Select node output…"
        emptyMessage="No matching node outputs."
        onChange={onChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Node output' });
    vi.spyOn(input.parentElement!, 'getBoundingClientRect').mockReturnValue({
      left: window.innerWidth - 120,
      right: window.innerWidth + 80,
      top: window.innerHeight - 40,
      bottom: window.innerHeight - 4,
      width: 200,
      height: 36,
      x: window.innerWidth - 120,
      y: window.innerHeight - 40,
      toJSON: () => ({}),
    });
    fireEvent.focus(input);
    const menu = screen.getByRole('listbox', { name: 'Node outputs' });
    expect(menu.parentElement).toBe(document.body);
    expect(
      Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width),
    ).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(
      Number.parseFloat(menu.style.top) + Number.parseFloat(menu.style.maxHeight),
    ).toBeLessThanOrEqual(window.innerHeight - 40);
    fireEvent.change(input, { target: { value: 'unmatched' } });
    fireEvent.blur(input);
    expect(input).toHaveProperty('value', 'Capture · artifactId');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it.each([
    ['FLOW_VARIABLE', 'FLOW', 'Flow variables'],
    ['GLOBAL_VARIABLE', 'RUN_GROUP', 'Run-group variables'],
  ] as const)(
    'filters and selects %s names without changing stored binding semantics',
    (kind, scope, scopeLabel) => {
      const configured = { ...node, bindings: { ...node.bindings, value2: { kind, name: '' } } };
      const setters = ['static1', 'static2'].map((name) => ({
        ...node,
        id: name,
        type: 'flow.set_variable',
        config: { name, scope },
      }));
      const graph = {
        ...workflow,
        nodes: [...workflow.nodes, ...setters],
        edges: [
          ...workflow.edges.filter((edge) => edge.sourceNodeId !== 'delay'),
          { id: 'to-set1', sourceNodeId: 'delay', sourcePort: 'success', targetNodeId: 'static1' },
          {
            id: 'to-set2',
            sourceNodeId: 'static1',
            sourcePort: 'success',
            targetNodeId: 'static2',
          },
          {
            id: 'to-report',
            sourceNodeId: 'static2',
            sourcePort: 'success',
            targetNodeId: node.id,
          },
        ],
      };
      const ui = inspector({ node: configured, workflow: graph });
      const input = screen.getByRole('combobox', { name: 'value2 variable name' });
      expect(input.getAttribute('list')).toBeNull();
      expect(input.getAttribute('autocomplete')).toBe('off');
      fireEvent.focus(input);
      let menu = screen.getByRole('listbox', { name: scopeLabel });
      expect(menu.parentElement).toBe(document.body);
      expect(
        within(menu)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['static1', 'static2']);
      fireEvent.change(input, { target: { value: 'tic2' } });
      menu = screen.getByRole('listbox', { name: scopeLabel });
      expect(
        within(menu)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['static2']);
      fireEvent.pointerDown(within(menu).getByRole('option'));
      fireEvent.click(within(menu).getByRole('option'));
      expect(input).toHaveProperty('value', 'static2');
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(ui.props.execute).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
      expect(ui.props.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            bindings: expect.objectContaining({ value2: { kind, name: 'static2' } }),
          }),
        }),
        undefined,
      );
    },
  );

  it('keeps custom names, supports keyboard selection, and contains its popup at the bottom/right screen edge', () => {
    const changed = vi.fn();
    function Editor() {
      const [value, setValue] = useState('');
      return (
        <BindingReferenceField
          id="variable-test"
          label="Variable name"
          menuLabel="Flow variables"
          value={value}
          options={['static1', 'static2'].map((name) => ({ value: name, label: name }))}
          allowCustomValue
          placeholder="Enter or choose a variable"
          emptyMessage="No suggestions. Enter a variable name."
          invalid={false}
          onChange={(name) => {
            setValue(name);
            changed(name);
          }}
        />
      );
    }
    const ui = render(<Editor />);
    const input = screen.getByRole('combobox', { name: 'Variable name' });
    const container = input.parentElement!;
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: window.innerWidth - 120,
      right: window.innerWidth + 80,
      top: window.innerHeight - 44,
      bottom: window.innerHeight - 8,
      width: 200,
      height: 36,
      x: window.innerWidth - 120,
      y: window.innerHeight - 44,
      toJSON: () => ({}),
    });
    fireEvent.focus(input);
    let menu = screen.getByRole('listbox');
    expect(
      Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width),
    ).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(
      Number.parseFloat(menu.style.top) + Number.parseFloat(menu.style.maxHeight),
    ).toBeLessThanOrEqual(window.innerHeight - 44);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe('variable-test-option-1');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveProperty('value', 'static2');
    expect(changed).toHaveBeenLastCalledWith('static2');
    fireEvent.change(input, { target: { value: 'customName' } });
    expect(screen.getByText('No suggestions. Enter a variable name.')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input).toHaveProperty('value', 'customName');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(changed).toHaveBeenLastCalledWith('');
    fireEvent.click(screen.getByRole('button', { name: 'Show flow variables' }));
    menu = screen.getByRole('listbox');
    fireEvent.scroll(menu);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.scroll(document);
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show flow variables' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
    ui.unmount();
    expect(document.querySelector('[data-binding-reference-menu]')).toBeNull();
  });

  it('closes variable suggestions on Escape without cancelling the Call API request editor', () => {
    const http = toWorkflowNodeCatalog(
      parseNodeCatalogResponse({
        statusCode: 200,
        data: { catalogHash: 'a'.repeat(64), nodes: [httpFixture.definition] },
      }).nodes,
    )[0]!;
    const httpNode = {
      ...node,
      type: http.type,
      config: newCallApiConfig(),
      bindings: { requestPath: { kind: 'FLOW_VARIABLE', name: '' } },
    };
    const cancel = vi.fn();
    render(
      <CallApiRequestDialog
        draft={createNodeConfigurationDraft(httpNode, 0, http)}
        definition={http}
        workflow={{
          ...workflow,
          nodes: workflow.nodes.map((entry) => (entry.id === node.id ? httpNode : entry)),
        }}
        inputSchema={fixture.inputSchema}
        nodeId={node.id}
        catalog={[...catalog, http]}
        disabled={false}
        onDone={vi.fn()}
        onCancel={cancel}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'requestPath variable name' });
    fireEvent.focus(input);
    expect(screen.getByRole('listbox', { name: 'Flow variables' })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('T49 report inspector', () => {
  it('starts with Literal empty text, offers five sources, supports false and keeps help in a tooltip', () => {
    const ui = inspector({ node: { ...node, ...newSaveReportValues() } });
    expect(row(1).getByRole('textbox', { name: /Value/ })).toHaveProperty('value', '');
    const source = row(1).getByLabelText('Value value source');
    fireEvent.click(source);
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Literal', 'Workflow input', 'Node output', 'Flow variable', 'Run-group variable']);
    fireEvent.keyDown(source, { key: 'Escape' });
    fireEvent.change(screen.getByLabelText('Field 1 type'), { target: { value: 'boolean' } });
    expect(row(1).getByRole('checkbox')).toHaveProperty('checked', false);
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'Passed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Report fields help' }));
    expect(screen.getByRole('tooltip').textContent).toContain('passwords or access tokens');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(ui.props.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          config: { fields: [{ name: 'Passed', type: 'boolean', inputKey: 'value1' }] },
          bindings: { value1: { kind: 'LITERAL', value: false } },
        }),
      }),
      undefined,
    );
    expect(screen.queryByText('Outputs', { exact: true })).toBeNull();
  });
  it('preserves bindings on rename/reorder/removal, and Discard restores the saved configuration', () => {
    const ui = inspector();
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move field 1 down' }));
    expect(screen.getByLabelText('Field 2 name')).toHaveProperty('value', 'Renamed');
    expect(row(2).getByLabelText('value1 workflow input')).toHaveProperty('value', 'productName');
    fireEvent.click(screen.getByRole('button', { name: 'Remove field 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    const payload = ui.props.execute.mock.calls[0]![0].payload;
    expect(payload.config.fields[0]).toMatchObject({ name: 'Renamed', inputKey: 'value1' });
    expect(payload.bindings.value1).toEqual(node.bindings.value1);
    expect(payload.bindings).not.toHaveProperty('value2');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Field 1 name')).toHaveProperty('value', 'Product name');
  });
  it('keeps empty text and zero, creates new rows without renumbering, and handles saved malformed config explicitly', () => {
    const ui = inspector({ node: { ...node, ...newSaveReportValues() } });
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'Text' } });
    const value = row(1).getByRole('textbox', { name: /Value/ });
    fireEvent.change(value, { target: { value: 'temporary' } });
    fireEvent.change(value, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fireEvent.change(screen.getByLabelText('Field 2 type'), { target: { value: 'number' } });
    fireEvent.change(screen.getByLabelText('Field 2 name'), { target: { value: 'Count' } });
    expect(row(2).getByRole('spinbutton')).toHaveProperty('value', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(ui.props.execute.mock.calls[0]![0].payload.bindings).toEqual({
      value1: { kind: 'LITERAL', value: '' },
      value2: { kind: 'LITERAL', value: 0 },
    });
    ui.unmount();
    const broken = inspector({ node: { ...node, config: { unexpected: true } } });
    expect(screen.getByRole('button', { name: 'Configure report fields' })).toBeTruthy();
    expect(broken.props.execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Configure report fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('button', { name: 'Configure report fields' })).toBeTruthy();
  });
  it('allows individually valid schema repairs, and protects stale drafts and incompatible references', () => {
    const second = { ...node, id: 'report2' };
    const ui = inspector({ workflow: { ...workflow, nodes: [...workflow.nodes, second] } });
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'Renamed' } });
    expect(screen.getByText(SAVE_REPORT_COLUMNS_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      false,
    );
    fireEvent.change(screen.getByLabelText('Field 1 type'), { target: { value: 'number' } });
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.change(screen.getByLabelText('Field 1 type'), { target: { value: 'string' } });
    ui.rerender(<NodeConfigurationInspector {...ui.props} revision={1} />);
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByText('Draft is out of date')).toBeTruthy();
    expect(ui.props.execute).not.toHaveBeenCalled();
  });
});
