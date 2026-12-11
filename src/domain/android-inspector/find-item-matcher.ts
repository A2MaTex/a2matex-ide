import {
  SELECTOR_MAX_COORDINATE,
  type InspectorBounds,
  type SelectorHierarchy,
} from './android-inspector';
export interface FindPreview {
  container?: InspectorBounds;
  containerIndex?: number;
  target: {
    nodeId: string;
    bounds: InspectorBounds;
    point: [number, number];
    text: string;
    contentDescription: string;
  } | null;
  error?: { code: string; reason: string };
}
const empty = (bounds: InspectorBounds) =>
  bounds.left >= bounds.right || bounds.top >= bounds.bottom;
const hidden: InspectorBounds = { left: 0, top: 0, right: 0, bottom: 0 };
export function intersectSelectorBounds(a: InspectorBounds, b: InspectorBounds): InspectorBounds {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

export function selectorHierarchyClips(
  view: SelectorHierarchy,
  display: { width: number; height: number },
): InspectorBounds[] | null {
  const geometry = hierarchyGeometry(view, display);
  if (!geometry) return null;
  // Picker consumers must never use uncertain geometry as selectable coordinates.
  return geometry.clips.map((bounds, i) => (geometry.uncertain[i] ? hidden : bounds));
}

function hierarchyGeometry(
  view: SelectorHierarchy,
  display: { width: number; height: number },
): { clips: InspectorBounds[]; uncertain: boolean[] } | null {
  const nodes = view.nodes;
  if (!nodes.length || nodes[0].parent !== -1 || nodes[0].subtreeEnd !== nodes.length) return null;
  const clips: InspectorBounds[] = [
    { left: 0, top: 0, right: display.width, bottom: display.height },
  ];
  const uncertain: boolean[] = [false];
  for (let i = 1; i < nodes.length; i++) {
    const n = nodes[i];
    if (
      n.parent < 0 ||
      n.parent >= i ||
      n.subtreeEnd <= i ||
      n.subtreeEnd > nodes[n.parent].subtreeEnd ||
      nodes[n.parent].subtreeEnd <= i
    )
      return null;
    if (!n.visible) {
      clips[i] = hidden;
      uncertain[i] = false;
      continue;
    }
    const invalid = Boolean(
      n.invalidBounds ||
      (n.bounds && (n.bounds.left > n.bounds.right || n.bounds.top > n.bounds.bottom)),
    );
    uncertain[i] = uncertain[n.parent] || invalid;
    clips[i] =
      n.bounds && !invalid ? intersectSelectorBounds(clips[n.parent], n.bounds) : clips[n.parent];
  }
  return { clips, uncertain };
}

/** Runtime-parity simple keyword preview; no capture or device action. */
export function matchFindItem(
  operation: string,
  inputs: { containerResourceId: string; keyword: string },
  view: SelectorHierarchy,
  display: { width: number; height: number },
): FindPreview {
  const result: FindPreview = { target: null };
  const fail = (code: string, reason: string) => ({ ...result, error: { code, reason } });
  if (
    !['EQ', 'CONTAINS'].includes(operation) ||
    Object.keys(inputs).length !== 2 ||
    ![inputs.containerResourceId, inputs.keyword].every(
      (v) => typeof v === 'string' && v.length > 0 && !/[\uD800-\uDFFF]/u.test(v),
    )
  )
    return fail('COMMAND_INPUT_UNSUPPORTED', 'selection_invalid');
  if (
    !Number.isInteger(display.width) ||
    !Number.isInteger(display.height) ||
    display.width <= 0 ||
    display.height <= 0
  )
    return fail('COMMAND_INPUT_UNSUPPORTED', 'display_invalid');
  const geometry = hierarchyGeometry(view, display);
  if (!geometry) return fail('COMMAND_FAILED', 'snapshot_invalid');
  const { clips, uncertain } = geometry;
  const nodes = view.nodes;
  let container = -1;
  for (let i = 1; i < nodes.length; i++) {
    if (nodes[i].resourceId !== inputs.containerResourceId || empty(clips[i])) continue;
    if (uncertain[i]) return fail('COMMAND_FAILED', 'container_bounds_invalid');
    if (!nodes[i].bounds) continue;
    if (container >= 0) return fail('ELEMENT_AMBIGUOUS', 'container_ambiguous');
    container = i;
  }
  if (container < 0) return fail('ELEMENT_CONTAINER_NOT_FOUND', 'container_missing');
  result.container = clips[container];
  result.containerIndex = container;
  const matches = (text: string) =>
    operation === 'EQ' ? text === inputs.keyword : text.includes(inputs.keyword);
  let selected = -1,
    lastMatch = -1;
  for (let i = nodes[container].subtreeEnd - 1; i > container; i--) {
    const n = nodes[i];
    if (empty(clips[i]) || !(matches(n.text) || matches(n.contentDescription))) continue;
    if (uncertain[i]) return fail('COMMAND_FAILED', 'target_bounds_invalid');
    if (!n.bounds) continue;
    if (!(lastMatch > i && lastMatch < n.subtreeEnd)) selected = i;
    lastMatch = i;
  }
  if (selected < 0) return result;
  const bounds = clips[selected];
  if (
    bounds.left < 0 ||
    bounds.top < 0 ||
    bounds.right > SELECTOR_MAX_COORDINATE ||
    bounds.bottom > SELECTOR_MAX_COORDINATE
  )
    return fail('COMMAND_INPUT_UNSUPPORTED', 'target_geometry_invalid');
  result.target = {
    nodeId: nodes[selected].nodeId,
    bounds,
    point: [
      bounds.left + Math.floor((bounds.right - bounds.left) / 2),
      bounds.top + Math.floor((bounds.bottom - bounds.top) / 2),
    ],
    text: nodes[selected].text,
    contentDescription: nodes[selected].contentDescription,
  };
  return result;
}
