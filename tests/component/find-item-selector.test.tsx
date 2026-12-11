import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fixtures from '../fixtures/find-item-matcher.json';
import { parseUiHierarchy } from '@electron/main/services/android-inspector/ui-hierarchy-parser';
import { CoordinatePickerDialog } from '@presentation/features/android-inspector/CoordinatePicker';
import { useAndroidCaptureStore } from '@presentation/features/android-inspector/android-capture-store';
import type { InspectorSnapshot } from '@domain/android-inspector/android-inspector';

const saved = useAndroidCaptureStore.getState();
const snapshot: InspectorSnapshot = {
  snapshotId: 'screen',
  deviceId: 'device',
  capturedAt: '2026-12-10T00:00:00Z',
  screenshot: { mimeType: 'image/png', width: 100, height: 200, bytes: new Uint8Array([1]) },
  screen: { width: 100, height: 200 },
  ...parseUiHierarchy(fixtures.cases[0].xml),
};
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:test');
      static revokeObjectURL = vi.fn();
    },
  );
  useAndroidCaptureStore.setState({
    ...saved,
    devices: [{ deviceId: 'device', usable: true, status: 'device' }],
    listState: 'ready',
    deviceId: 'device',
    snapshot,
    capturing: false,
    loadDevices: vi.fn(async () => {}),
    capture: vi.fn(async () => true),
  });
});
afterEach(() => {
  cleanup();
  useAndroidCaptureStore.setState(saved, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function picker(container = true) {
  const onApplySelector = vi.fn();
  const onClose = vi.fn();
  const ui = render(
    <CoordinatePickerDialog
      nodeLabel="Find Item"
      spec={{ unit: 'px', slots: [] }}
      initial={{}}
      bindingInputs={{}}
      selector={{ field: container ? 'containerResourceId' : 'selector_id', container }}
      onApply={vi.fn()}
      onApplySelector={onApplySelector}
      onClose={onClose}
    />,
  );
  return { ...ui, onApplySelector, onClose };
}
function clickScreen() {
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
  fireEvent.pointerMove(view, { clientX: 20, clientY: 15 });
  fireEvent.click(view, { clientX: 20, clientY: 15 });
  return view;
}
function chooseContainer() {
  fireEvent.click(
    within(screen.getByRole('listbox')).getByRole('option', { name: /com.example:id\/list/ }),
  );
}

describe('T30 shared Find container picker', () => {
  it('warns about leaf containers without blocking empty lists or ordinary resource-ID selection', () => {
    const xml = fixtures.cases[0].xml.replace(
      'text="Phiếu A"',
      'resource-id="labelShopUserName" text="BOOKMEDI"',
    );
    act(() =>
      useAndroidCaptureStore.setState({
        snapshot: { ...snapshot, snapshotId: 'leaf', ...parseUiHierarchy(xml) },
      }),
    );
    const ui = picker();
    clickScreen();
    expect(screen.getByRole('status').textContent).toContain('no child elements');
    expect(screen.getByRole('status').textContent).toContain('Read Text');
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      false,
    );
    chooseContainer();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(
      within(screen.getByRole('listbox')).getByRole('option', { name: /labelShopUserName/ }),
    );
    expect(screen.getByRole('status')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use this container' }));
    expect(ui.onApplySelector).toHaveBeenCalledWith('labelShopUserName', expect.anything());
    ui.unmount();
    picker(false);
    clickScreen();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Use this resource ID' })).toHaveProperty(
      'disabled',
      false,
    );
  });
  it('reuses crosshair, point marker, area selection, candidates and metadata then returns only the container ID', () => {
    const ui = picker();
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      true,
    );
    const view = clickScreen();
    expect(screen.getByLabelText('Picked point')).toBeTruthy();
    expect(view.querySelectorAll('.mix-blend-difference').length).toBe(2);
    expect(screen.getByLabelText('2 matching elements')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      true,
    );
    chooseContainer();
    expect(screen.getByText('Bounds')).toBeTruthy();
    expect(screen.getByText('Content desc')).toBeTruthy();
    expect(
      screen
        .getAllByRole('button', { name: 'Copy resource ID' })
        .every((button) => !(button as HTMLButtonElement).disabled),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Use this container' }));
    expect(ui.onApplySelector).toHaveBeenCalledWith(
      'com.example:id/list',
      expect.objectContaining({ resourceId: 'com.example:id/list' }),
    );
  });
  it('accepts unqualified IDs but rejects duplicate containers and never falls back to coordinates', () => {
    const xml = fixtures.cases[0].xml.replaceAll('com.example:id/list', 'homeLazyColumn');
    act(() =>
      useAndroidCaptureStore.setState({
        snapshot: { ...snapshot, snapshotId: 'raw', ...parseUiHierarchy(xml) },
      }),
    );
    const ui = picker();
    clickScreen();
    fireEvent.click(
      within(screen.getByRole('listbox')).getByRole('option', { name: /homeLazyColumn/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use this container' }));
    expect(ui.onApplySelector.mock.calls[0][0]).toBe('homeLazyColumn');
    ui.unmount();
    const duplicate = fixtures.cases.find((v) => v.id === 'duplicate-container')!;
    act(() =>
      useAndroidCaptureStore.setState({
        snapshot: { ...snapshot, snapshotId: 'dup', ...parseUiHierarchy(duplicate.xml) },
      }),
    );
    picker();
    clickScreen();
    chooseContainer();
    expect(screen.getByText(/more than one visible container/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      true,
    );
  });
  it('discards on Cancel and fences Apply and markers after recapture or device change', () => {
    const ui = picker();
    clickScreen();
    chooseContainer();
    act(() => useAndroidCaptureStore.setState({ capturing: true, snapshot: null }));
    expect(screen.queryByLabelText('Picked point')).toBeNull();
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      true,
    );
    act(() =>
      useAndroidCaptureStore.setState({
        capturing: false,
        snapshot: { ...snapshot, snapshotId: 'fresh' },
      }),
    );
    expect(screen.getByRole('button', { name: 'Use this container' })).toHaveProperty(
      'disabled',
      true,
    );
    clickScreen();
    chooseContainer();
    act(() => useAndroidCaptureStore.setState({ deviceId: 'other', snapshot: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ui.onClose).toHaveBeenCalled();
    expect(ui.onApplySelector).not.toHaveBeenCalled();
  });
});
