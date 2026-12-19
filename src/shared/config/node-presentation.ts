/** Edit this list to change category order in the palette. Unknown categories follow alphabetically. */
export const NODE_CATEGORY_ORDER: readonly string[] = ['Android', 'Flow', 'Utility'];

/**
 * Manual Studio presentation settings, keyed by the stable node type.
 * Smaller order appears first in both add menus; category grouping still applies in the palette.
 * Icon keys are rendered by presentation/features/workflow-editor/node-icons.tsx.
 * These settings do not change saved workflows, catalog contracts or execution order.
 */
export const NODE_PRESENTATION: Readonly<Record<string, { icon: string; order: number }>> = {
  // Android actions
  'android.tap': { icon: 'mouse-pointer-click', order: 1 },
  'android.swipe': { icon: 'move', order: 2 },
  'android.long_press': { icon: 'hand', order: 3 },
  'android.input_text': { icon: 'keyboard', order: 4 },
  'android.key_event': { icon: 'keyboard', order: 5 },
  'android.launch_app': { icon: 'smartphone', order: 6 },
  'android.check_element': { icon: 'scan-search', order: 7 },
  'android.find_item': { icon: 'scan-search', order: 8 },
  'android.read_text': { icon: 'text-search', order: 9 },
  'android.screenshot': { icon: 'camera', order: 10 },
  'android.press_back': { icon: 'arrow-left', order: 11 },
  'android.press_home': { icon: 'house', order: 12 },

  // Flow
  'flow.start': { icon: 'play', order: 1 },
  'flow.switch': { icon: 'git-branch', order: 2 },
  'flow.delay': { icon: 'timer', order: 3 },
  'flow.end': { icon: 'square', order: 4 },

  // Utility
  'network.http.request': { icon: 'globe', order: 1 },
  'flow.set_variable': { icon: 'variable', order: 2 },
  'flow.save_report': { icon: 'variable', order: 3 },
};

export function compareNodePresentation(
  left: { type: string; displayName: string },
  right: { type: string; displayName: string },
): number {
  const leftOrder = NODE_PRESENTATION[left.type]?.order ?? Infinity;
  const rightOrder = NODE_PRESENTATION[right.type]?.order ?? Infinity;
  return (
    (leftOrder === rightOrder ? 0 : leftOrder - rightOrder) ||
    left.displayName.localeCompare(right.displayName) ||
    left.type.localeCompare(right.type)
  );
}

export function compareNodeCategories(left: string, right: string): number {
  const leftIndex = NODE_CATEGORY_ORDER.indexOf(left);
  const rightIndex = NODE_CATEGORY_ORDER.indexOf(right);
  const leftOrder = leftIndex < 0 ? Infinity : leftIndex;
  const rightOrder = rightIndex < 0 ? Infinity : rightIndex;
  return (leftOrder === rightOrder ? 0 : leftOrder - rightOrder) || left.localeCompare(right);
}
