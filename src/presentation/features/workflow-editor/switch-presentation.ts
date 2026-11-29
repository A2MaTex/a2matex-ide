const SWITCH_OPERATOR_LABELS: Record<string, string> = {
  EQ: 'Equals',
  NE: 'Does not equal',
  LT: 'Is less than',
  LTE: 'Is less than or equal to',
  GT: 'Is greater than',
  GTE: 'Is greater than or equal to',
  CONTAINS: 'Contains',
  NOT_CONTAINS: 'Does not contain',
  STARTS_WITH: 'Starts with',
  ENDS_WITH: 'Ends with',
  IS_EMPTY: 'Is empty',
  IS_NOT_EMPTY: 'Is not empty',
  IS_TRUE: 'Is true',
  IS_FALSE: 'Is false',
};

export function switchOperatorLabel(operator: string) {
  return SWITCH_OPERATOR_LABELS[operator] ?? operator;
}
