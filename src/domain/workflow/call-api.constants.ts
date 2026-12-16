export const CALL_API_TYPE = 'network.http.request';
export const NODE_FIELD_NAME_MAX_LENGTH = 100;
export const NODE_FIELD_NAME_PATTERN = /^[a-z][a-zA-Z0-9]*$/;
export const WORKFLOW_INPUT_MAX_FIELDS = 100;
export const CALL_API_MIN_RUNTIME_VERSION = '0.4.0';
export const DEFAULT_CALL_API_TIMEOUT_MS = 30_000;
export const CALL_API_MAX_CONFIG_BYTES = 64 * 1024;
export const CALL_API_MAX_TEXT_BODY_BYTES = 64 * 1024;
export const CALL_API_MAX_URL_BYTES = 8 * 1024;
export const CALL_API_MAX_HEADER_BYTES = 16 * 1024;
export const CALL_API_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;
export const CALL_API_MAX_RESPONSE_TEXT_BYTES = 2048;
export const CALL_API_MAX_JSON_DEPTH = 16;
export const CALL_API_CONFIG_TEMPLATE_DEPTH = 2;
export const CALL_API_JSON_INDENT = '  ';
export const CALL_API_NETWORK_SCHEMA_VERSION = 1;
export const CallApiMethod = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export const CallApiResponseMode = ['REQUIRE_2XX', 'RETURN_STATUS'] as const;
export const CALL_API_BINDING_KEYS_FROM = [
  'config.query[].inputKey',
  'config.headers[].inputKey',
  'config.authorization.inputKey',
  'config.body.slots[].inputKey',
  'config.body.fields[].inputKey',
] as const;
export const CALL_API_RESERVED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'host',
  'content-type',
  'content-length',
  'transfer-encoding',
  'connection',
  'trailer',
  'te',
  'upgrade',
  'expect',
  'accept-encoding',
  'proxy-connection',
  'keep-alive',
]);
export const CALL_API_HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
