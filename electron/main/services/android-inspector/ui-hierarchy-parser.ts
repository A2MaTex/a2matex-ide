import { SaxesParser } from 'saxes';

import { AndroidInspectorError } from '@application/android-inspector/android-inspector';
import type { InspectorBounds, InspectorNode } from '@domain/android-inspector/android-inspector';
import {
  SELECTOR_HIERARCHY_MAX_BYTES,
  type SelectorHierarchy,
  type SelectorHierarchyNode,
} from '@domain/android-inspector/android-inspector';

const DEFAULT_MAX_NODES = 20_000;
const MIN_XML_EDGE = -(2 ** 31);
const MAX_XML_EDGE = 2 ** 31 - 1;
const boundsPattern = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;

function optionalAttribute(attributes: Record<string, string>, name: string) {
  const value = attributes[name]?.trim();
  return value ? value : undefined;
}

function parseHierarchyBounds(value: string | undefined): InspectorBounds | null {
  const match = value?.match(boundsPattern);
  if (!match) return null;
  const [, left, top, right, bottom] = match;
  const bounds = {
    left: Number(left),
    top: Number(top),
    right: Number(right),
    bottom: Number(bottom),
  };
  if (
    Object.values(bounds).some(
      (v) => !Number.isInteger(v) || v < MIN_XML_EDGE || v > MAX_XML_EDGE,
    ) ||
    bounds.right < bounds.left ||
    bounds.bottom < bounds.top
  ) {
    return null;
  }
  return bounds;
}

export function parseInspectorBounds(value: string | undefined): InspectorBounds | null {
  const bounds = parseHierarchyBounds(value);
  return bounds && bounds.left < bounds.right && bounds.top < bounds.bottom ? bounds : null;
}

export interface ParsedUiHierarchy {
  nodes: InspectorNode[];
  selectorHierarchy?: SelectorHierarchy;
  warnings: string[];
}

function matchingNode(
  attributes: Record<string, string>,
  index: number,
  parent: number,
  inheritedVisible: boolean,
): SelectorHierarchyNode | null {
  const node: SelectorHierarchyNode = {
    nodeId: `node-${index}`,
    parent,
    subtreeEnd: 0,
    visible: inheritedVisible && attributes['visible-to-user'] !== 'false',
    resourceId: attributes['resource-id'] ?? '',
    text: attributes.text ?? '',
    contentDescription: attributes['content-desc'] ?? '',
  };
  if (Object.hasOwn(attributes, 'class')) node.className = attributes.class;
  if (Object.hasOwn(attributes, 'package')) node.packageName = attributes.package;
  const states = {
    'visible-to-user': 'visible',
    enabled: 'enabled',
    clickable: 'clickable',
    'long-clickable': 'longClickable',
    checkable: 'checkable',
    checked: 'checked',
    selected: 'selected',
    scrollable: 'scrollable',
  } as const;
  for (const [xmlName, name] of Object.entries(states)) {
    const value = attributes[xmlName];
    if (value === undefined) continue;
    if (value !== 'true' && value !== 'false') return null;
    if (name !== 'visible') node[name] = value === 'true';
  }
  if (attributes.bounds !== undefined) {
    const bounds = parseHierarchyBounds(attributes.bounds);
    if (bounds) node.bounds = bounds;
    else node.invalidBounds = true;
  }
  return node;
}

export function parseUiHierarchy(
  xml: string,
  options: { maxNodes?: number } = {},
): ParsedUiHierarchy {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new AndroidInspectorError(
      'HIERARCHY_INVALID',
      'The Android hierarchy contains unsupported XML declarations.',
      false,
    );
  }

  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const nodes: InspectorNode[] = [];
  const stack: Array<{
    name: string;
    retainedParent?: string;
    selectorIndex?: number;
    depth: number;
    namespace: string;
    invalidGeometry: boolean;
  }> = [];
  const hierarchy: SelectorHierarchy = {
    nodes: [
      {
        nodeId: 'hierarchy',
        parent: -1,
        subtreeEnd: 0,
        visible: true,
        resourceId: '',
        text: '',
        contentDescription: '',
      },
    ],
  };
  let matchingAvailable = Buffer.byteLength(xml, 'utf8') <= SELECTOR_HIERARCHY_MAX_BYTES;
  let seenRoot = false;
  let skippedBounds = 0;
  let parserError: Error | null = null;
  let traversalIndex = 0;
  const parser = new SaxesParser({ xmlns: false });

  parser.on('error', (error) => {
    parserError = error;
  });
  parser.on('doctype', () => {
    parserError = new Error('DOCTYPE is not supported');
  });
  parser.on('text', (text) => {
    if (/[^\p{White_Space}]/u.test(text)) matchingAvailable = false;
  });
  parser.on('cdata', (text) => {
    if (/[^\p{White_Space}]/u.test(text)) matchingAvailable = false;
  });
  parser.on('processinginstruction', () => {
    matchingAvailable = false;
  });
  parser.on('opentag', (tag) => {
    let nodeId: string | undefined;
    const frame = stack.at(-1);
    let selectorIndex: number | undefined;
    const depth = frame?.depth ?? 0;
    const namespace = tag.attributes.xmlns ?? frame?.namespace ?? '';
    let invalidGeometry = frame?.invalidGeometry ?? false;
    if (namespace !== '') matchingAvailable = false;
    if (!frame) {
      if (seenRoot || tag.name !== 'hierarchy') matchingAvailable = false;
      seenRoot = true;
    } else if (tag.name !== 'node') matchingAvailable = false;
    if (tag.name === 'node') {
      if (traversalIndex >= maxNodes) {
        throw new AndroidInspectorError(
          'HIERARCHY_TOO_LARGE',
          `The Android hierarchy exceeds the ${maxNodes.toLocaleString()} node limit.`,
        );
      }
      const index = traversalIndex;
      traversalIndex += 1;
      if (matchingAvailable) {
        const parent = frame?.selectorIndex ?? 0;
        const complete = matchingNode(
          tag.attributes,
          index,
          parent,
          hierarchy.nodes[parent].visible,
        );
        if (!complete) matchingAvailable = false;
        else {
          selectorIndex = hierarchy.nodes.length;
          hierarchy.nodes.push(complete);
        }
      }
      const bounds = parseHierarchyBounds(tag.attributes.bounds);
      invalidGeometry ||= tag.attributes.bounds !== undefined && !bounds;
      if (
        !bounds ||
        bounds.left >= bounds.right ||
        bounds.top >= bounds.bottom ||
        invalidGeometry
      ) {
        skippedBounds += 1;
      } else {
        nodeId = `node-${index}`;
        const parentId = frame?.retainedParent;
        nodes.push({
          nodeId,
          ...(parentId ? { parentId } : {}),
          traversalIndex: index,
          depth,
          packageName: optionalAttribute(tag.attributes, 'package'),
          resourceId: tag.attributes['resource-id'] || undefined,
          className: optionalAttribute(tag.attributes, 'class') ?? 'android.view.View',
          text: optionalAttribute(tag.attributes, 'text'),
          contentDescription: optionalAttribute(tag.attributes, 'content-desc'),
          bounds,
          clickable: tag.attributes.clickable === 'true',
          enabled: tag.attributes.enabled !== 'false',
        });
      }
    }
    stack.push({
      name: tag.name,
      retainedParent: nodeId ?? frame?.retainedParent,
      selectorIndex,
      depth: depth + (tag.name === 'node' ? 1 : 0),
      namespace,
      invalidGeometry,
    });
  });
  parser.on('closetag', () => {
    const frame = stack.pop();
    if (frame?.selectorIndex !== undefined)
      hierarchy.nodes[frame.selectorIndex].subtreeEnd = hierarchy.nodes.length;
  });

  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof AndroidInspectorError) throw error;
    parserError = error instanceof Error ? error : new Error('Invalid hierarchy XML');
  }
  if (parserError) {
    throw new AndroidInspectorError(
      'HIERARCHY_INVALID',
      'The Android hierarchy XML is malformed.',
      true,
    );
  }

  hierarchy.nodes[0].subtreeEnd = hierarchy.nodes.length;
  return {
    nodes,
    ...(matchingAvailable && seenRoot ? { selectorHierarchy: hierarchy } : {}),
    warnings: [
      ...(skippedBounds > 0
        ? [
            `Excluded ${skippedBounds} hierarchy node(s) with unusable screen coordinates from the picker.`,
          ]
        : []),
      ...(!matchingAvailable
        ? ['List selector preview unavailable: hierarchy is incompatible with Runtime matching.']
        : []),
    ],
  };
}
