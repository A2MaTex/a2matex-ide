import type { FieldValueSchema } from '@domain/schema/object-value-schema';

// Presentation copy only: the catalog remains authoritative for allowed values.
const OPTION_GUIDES: Record<string, string> = {
  ABSOLUTE_PIXELS:
    'Use device-screen pixels measured from the top-left corner. Coordinates depend on the device resolution.',
  SCREEN_PERCENT:
    'Use 0–100 percent of each device’s screen: X from left to right, Y from top to bottom.',
  SELECTOR_ID:
    'Find a visible Android element by its exact resource ID, then use its center. Missing or ambiguous targets fail.',
  FULL_SCREEN: 'Capture the entire device screen. No crop coordinates are needed.',
  KEYCODE_ENTER: 'Send Enter. The focused app may submit or insert a new line.',
  KEYCODE_SEARCH: 'Send the Android Search key. Only apps that handle it will start a search.',
  KEYCODE_TAB: 'Move keyboard focus to the next field when supported by the app.',
  KEYCODE_BACK:
    'Send Android Back. Depending on the app, this may close the keyboard or return to the previous screen.',
  KEYCODE_HOME: 'Return to the Android home screen.',
  FLOW: 'Keep the variable in this device’s execution only. Other device executions cannot read it.',
  RUN_GROUP:
    'Share the variable among devices in this run group. Concurrent writes can replace one another; it is not shared with other runs.',
};

const FIELD_GUIDES: Record<string, string> = {
  targetMode: 'Choose how to locate the action target or screenshot region.',
  keyCode:
    'Send one Android key event. Its effect depends on the focused app; it does not guarantee form submission.',
  scope:
    'Choose which device executions can read this variable. Variables stay in memory for this run, not after Runtime restarts.',
  name: 'Choose a variable name. Use the same name when reading it; there is no declaration step.',
  packageName:
    'The installed app’s package identifier, such as org.lineageos.etar, not its display name. Open the app before picking its package from the device.',
  selector_id:
    'Use the exact Android resource ID, such as homeLazyColumn or com.example:id/submit. Visible text and content descriptions are not resource IDs.',
  waitMs:
    '0 checks once. Positive waits check immediately, then wait two seconds after each absent capture before checking again. Capture time counts toward this limit. Node timeout can end the search earlier; Cancel interrupts checking and Pause takes effect at a node boundary.',
  text: 'Enter text into the currently focused field. Focus it first with Tap. To submit, use a suitable Key Event or tap the app’s submit button.',
  message:
    'Write text to the development execution log. Use Run messages for configured outcome messages; do not include secrets.',
  value: 'Choose the value to save or compare. Match its type to the operation that will use it.',
};

export function optionGuide(option: string): string {
  return OPTION_GUIDES[option] ?? `Select ${option.replaceAll('_', ' ').toLowerCase()}.`;
}

export function fieldGuide(name: string, schema?: FieldValueSchema, nodeType?: string): string {
  let guide = schema?.description || FIELD_GUIDES[name];
  if (name === 'durationMs') {
    guide ||=
      nodeType === 'flow.delay'
        ? 'Wait this many milliseconds before continuing. Set node timeout long enough for the delay. 1000 ms = 1 second.'
        : 'Duration of the swipe or press, in milliseconds. 1000 ms = 1 second.';
  }
  if (!guide && /^(?:start|end)?[xy](?:Percent)?$/i.test(name)) {
    guide = `${/start/i.test(name) ? 'Start' : /end/i.test(name) ? 'End' : 'Target'} ${/x/i.test(name) ? 'horizontal' : 'vertical'} position from the screen’s top-left corner, in ${/Percent$/.test(name) ? 'percent (0–100)' : 'device pixels'}. For a screenshot, start is the top-left and end is the bottom-right crop point.`;
  }
  guide ||= `Set ${schema?.title ?? name.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ')} for this node.`;
  const details = [guide];
  if (schema?.type === 'integer' || schema?.type === 'number') {
    if (schema.type === 'integer') details.push('Use a whole number.');
    if (schema.minimum !== undefined) details.push(`Minimum: ${schema.minimum}.`);
    if (schema.maximum !== undefined) details.push(`Maximum: ${schema.maximum}.`);
  }
  if (schema?.type === 'string') {
    if (schema.minLength !== undefined) details.push(`Minimum length: ${schema.minLength}.`);
    if (schema.maxLength !== undefined) details.push(`Maximum length: ${schema.maxLength}.`);
    if (schema.enum)
      details.push(...schema.enum.map((option) => `${option}: ${optionGuide(option)}`));
  }
  if (schema?.default !== undefined) details.push(`Default: ${schema.default}.`);
  return details.join('\n');
}

export const BINDING_SOURCE_GUIDES: Record<string, string> = {
  LITERAL: 'Use a fixed value saved in this workflow.',
  WORKFLOW_INPUT: 'Use a value entered for this device when the run starts.',
  NODE_OUTPUT:
    'Read a compatible output from another node that has already completed on this device. If it has not run, the value is unavailable. In a loop, use its latest retained output.',
  FLOW_VARIABLE:
    'Read a named variable set earlier in this device execution. An unset name fails; it is not a blank value.',
  GLOBAL_VARIABLE:
    'Read a named variable shared by this run group’s devices. An unset name fails. Concurrent writes may replace one another.',
};

export const SWITCH_OPERATOR_GUIDES: Record<string, string> = {
  EQ: 'Match equal values of the same type; text comparison is case-sensitive.',
  NE: 'Match unequal values of the same type; text comparison is case-sensitive.',
  LT: 'Match numbers below the comparison value.',
  LTE: 'Match numbers below or equal to the comparison value.',
  GT: 'Match numbers above the comparison value.',
  GTE: 'Match numbers above or equal to the comparison value.',
  CONTAINS: 'Match text containing the comparison text, with case-sensitive matching.',
  NOT_CONTAINS:
    'Match text that does not contain the comparison text, with case-sensitive matching.',
  STARTS_WITH: 'Match text beginning with the comparison text, with case-sensitive matching.',
  ENDS_WITH: 'Match text ending with the comparison text, with case-sensitive matching.',
  IS_EMPTY: 'Match an empty string. Whitespace is not empty. No comparison value is needed.',
  IS_NOT_EMPTY: 'Match a nonempty string. No comparison value is needed.',
  IS_TRUE: 'Match the boolean true, not the text “true”. No comparison value is needed.',
  IS_FALSE: 'Match the boolean false, not the text “false”. No comparison value is needed.',
};
