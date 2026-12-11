export type AndroidDeviceStatus = 'device' | 'offline' | 'unauthorized' | 'unknown';

export interface AndroidDevice {
  deviceId: string;
  status: AndroidDeviceStatus;
  usable: boolean;
  model?: string;
  product?: string;
  deviceName?: string;
  transportId?: string;
}

export interface InspectorBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface InspectorNode {
  nodeId: string;
  parentId?: string;
  traversalIndex: number;
  depth: number;
  packageName?: string;
  resourceId?: string;
  className: string;
  text?: string;
  contentDescription?: string;
  bounds: InspectorBounds;
  clickable: boolean;
  enabled: boolean;
}

export const SELECTOR_HIERARCHY_MAX_BYTES = 1024 * 1024;
export const SELECTOR_MAX_COORDINATE = 100_000;
export const SELECTOR_BOOLEAN_ATTRIBUTES = [
  'enabled',
  'clickable',
  'longClickable',
  'checkable',
  'checked',
  'selected',
  'scrollable',
] as const;

/** Complete XML preorder; node zero is a synthetic root, with exclusive subtree ends. */
export interface SelectorHierarchyNode {
  nodeId: string;
  parent: number;
  subtreeEnd: number;
  bounds?: InspectorBounds;
  invalidBounds?: boolean;
  visible: boolean;
  resourceId: string;
  text: string;
  contentDescription: string;
  className?: string;
  packageName?: string;
  enabled?: boolean;
  clickable?: boolean;
  longClickable?: boolean;
  checkable?: boolean;
  checked?: boolean;
  selected?: boolean;
  scrollable?: boolean;
}

export interface SelectorHierarchy {
  nodes: SelectorHierarchyNode[];
}

export interface InspectorSnapshot {
  snapshotId: string;
  deviceId: string;
  capturedAt: string;
  screenshot: {
    mimeType: 'image/png';
    width: number;
    height: number;
    bytes: Uint8Array;
  };
  screen: {
    width?: number;
    height?: number;
    rotation?: number;
  };
  nodes: InspectorNode[];
  selectorHierarchy?: SelectorHierarchy;
  warnings: string[];
}
