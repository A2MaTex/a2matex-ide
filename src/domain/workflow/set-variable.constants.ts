export const SET_VARIABLE_TYPE = 'flow.set_variable';
export const SET_VARIABLE_MIN_RUNTIME_VERSION = '0.5.0';
export const SET_VARIABLE_OPERATIONS = ['ASSIGN', 'CONVERT', 'CALCULATE', 'BUILD_TEXT'] as const;
export const SET_VARIABLE_OPERATORS = [
  'ADD',
  'SUBTRACT',
  'MULTIPLY',
  'DIVIDE',
  'REMAINDER',
] as const;
export const SET_VARIABLE_SCALAR_TYPES = ['string', 'number', 'boolean'] as const;
export const SET_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
export const SET_VARIABLE_MAX_VALUE_BYTES = 64 * 1024;
export const SET_VARIABLE_BINDING_KEYS_FROM = [
  'config.initialInputKey',
  'config.steps[].inputKey',
  'config.parts[].inputKey',
] as const;
export const VARIABLE_OPERATION_LABELS = {
  ASSIGN: 'Assign value',
  CONVERT: 'Convert type',
  CALCULATE: 'Calculate',
  BUILD_TEXT: 'Build text',
};
export const VARIABLE_OPERATOR_LABELS = {
  ADD: 'Add',
  SUBTRACT: 'Subtract',
  MULTIPLY: 'Multiply',
  DIVIDE: 'Divide',
  REMAINDER: 'Remainder',
};
export const VARIABLE_OPERATOR_SYMBOLS = {
  ADD: '+',
  SUBTRACT: '−',
  MULTIPLY: '×',
  DIVIDE: '÷',
  REMAINDER: '%',
};
export const VARIABLE_TYPE_LABELS = { string: 'Text', number: 'Number', boolean: 'Boolean' };
