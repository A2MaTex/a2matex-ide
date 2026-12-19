import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { JsonValue } from '@shared/types/json-value';
import type { NodeConfigurationDraft } from '@domain/workflow/node-configuration-draft';
import { addWorkflowInputField } from '@domain/workflow/workflow-inputs';
import {
  isCallApiOrigin,
  callApiActiveDraft,
  callApiInputs,
  callApiRequestConfig,
  nextCallApiKey,
  validateCallApiConfiguration,
  type CallApiBody,
  type CallApiAuth,
} from '@domain/workflow/call-api';
import { CallApiMethod } from '@domain/workflow/call-api.constants';
import { validateWorkflowBinding } from '@domain/workflow/workflow-binding';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import { validateBindingReferences } from '@domain/workflow/workflow-validator';
import { Button } from '@presentation/components/ui/button';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import {
  RequestBinding,
  RequestRows,
  RequestBodyEditor,
  httpControl,
  type RequestFieldProps,
} from './CallApiRequestFields';

type Props = Omit<RequestFieldProps, 'config' | 'bindings' | 'setBinding' | 'addInput'> & {
  draft: NodeConfigurationDraft;
  disabled: boolean;
  onDone(draft: NodeConfigurationDraft, schema: JsonValue): void;
  onCancel(): void;
};
const tabs = ['Params', 'Headers', 'Authorization', 'Body'] as const;
export function CallApiRequestDialog(props: Props) {
  const content = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(() => structuredClone(props.draft));
  const stale = props.disabled || props.draft.baseRevision !== draft.baseRevision;
  const [schema, setSchema] = useState(props.inputSchema);
  const [tab, setTab] = useState<(typeof tabs)[number]>('Params');
  const [errors, setErrors] = useState<string[]>([]);
  const [errorTabs, setErrorTabs] = useState<string[]>([]);
  const [jsonInvalid, setJsonInvalid] = useState(false);
  const [jsonText, setJsonText] = useState(() => {
    const body = callApiRequestConfig(props.draft.config)?.body;
    return body?.type === 'JSON' ? JSON.stringify(body.template, null, 2) : '{}';
  });
  const [pendingMethod, setPendingMethod] = useState<string>();
  const [notice, setNotice] = useState(false);
  const bodyStash = useRef(new Map<string, CallApiBody>());
  const authStash = useRef(new Map<string, CallApiAuth>());
  const config = callApiRequestConfig(draft.config)!;
  const update = (field: string, value: JsonValue) =>
    setDraft((d) => ({ ...d, config: { ...d.config, [field]: value } }));
  const allocate = () => {
    const key = nextCallApiKey(draft.bindings);
    setDraft((d) => ({ ...d, bindings: { ...d.bindings, [key]: { kind: 'LITERAL', value: '' } } }));
    return key;
  };
  const fieldProps: RequestFieldProps = {
    ...props,
    config: draft.config,
    inputs: bindingInputsFor(props.definition, draft.config),
    bindings: draft.bindings,
    inputSchema: schema,
    setBinding: (key, binding) =>
      setDraft((d) => ({
        ...d,
        bindings: binding
          ? { ...d.bindings, [key]: binding }
          : Object.fromEntries(Object.entries(d.bindings).filter(([name]) => name !== key)),
      })),
    addInput: (field) => setSchema((current) => addWorkflowInputField(current, field)),
  };
  const switchBody = (type: CallApiBody['type']) => {
    bodyStash.current.set(config.body.type, config.body);
    const body =
      bodyStash.current.get(type) ??
      (type === 'NONE'
        ? { type }
        : type === 'JSON'
          ? { type, template: {}, slots: [] }
          : type === 'FORM'
            ? { type, fields: [] }
            : { type, fields: [], artifactRetention: 'KEEP' });
    update('body', body);
    setNotice(true);
  };
  const switchAuth = (type: CallApiAuth['type']) => {
    authStash.current.set(config.authorization.type, config.authorization);
    const next =
      authStash.current.get(type) ??
      (type === 'NONE'
        ? { type }
        : type === 'BEARER'
          ? { type, inputKey: allocate() }
          : { type, name: '', placement: 'HEADER', inputKey: allocate() });
    update('authorization', next);
    setNotice(true);
  };
  const finish = () => {
    if (stale) return;
    const active = callApiActiveDraft(draft.config, draft.bindings);
    const requestOnly = { ...active.config };
    delete requestOnly.responseFields;
    const issues = validateCallApiConfiguration(requestOnly, active.bindings);
    const inputs = bindingInputsFor(props.definition, requestOnly);
    for (const [key, input] of Object.entries(inputs))
      for (const message of validateWorkflowBinding(active.bindings[key], input))
        issues.push({ field: key, storage: 'binding', code: 'invalid', message });
    const prospective = {
      ...props.workflow,
      nodes: props.workflow.nodes.map((node) =>
        node.id === props.nodeId ? { ...node, ...active } : node,
      ),
    };
    const node = prospective.nodes.find((n) => n.id === props.nodeId)!;
    const references = validateBindingReferences(
      prospective,
      node,
      props.definition,
      props.catalog,
      schema,
    );
    const messages = [
      ...issues.map((issue) => issue.message),
      ...references.map((issue) => issue.message),
    ];
    if (config.body.type === 'JSON' && jsonInvalid)
      messages.unshift('Enter valid JSON within the request size/depth limits before applying.');
    if (messages.length) {
      setErrors([...new Set(messages)]);
      const locations = callApiInputs(config);
      const issueTabs: Array<(typeof tabs)[number]> = issues.map((issue) => {
        const location =
          issue.storage === 'binding'
            ? locations.get(issue.field)?.path[0]
            : issue.field.split('.')[0];
        return location === 'headers'
          ? 'Headers'
          : location === 'authorization'
            ? 'Authorization'
            : location === 'body'
              ? 'Body'
              : 'Params';
      });
      setErrorTabs(issueTabs);
      const first = issues[0]?.field ?? '';
      setTab(issueTabs[0] ?? (config.body.type === 'JSON' && jsonInvalid ? 'Body' : tab));
      requestAnimationFrame(() => {
        const selector =
          first === 'origin'
            ? '[aria-label="Server origin"]'
            : first === 'requestPath'
              ? '#http-requestPath-literal'
              : first === 'method'
                ? '[aria-label="HTTP method"]'
                : '[role="tabpanel"] input, [role="tabpanel"] textarea, [role="tabpanel"] select';
        content.current?.querySelector<HTMLElement>(selector)?.focus();
      });
      return;
    }
    props.onDone(
      { ...draft, ...active, bindingInputs: bindingInputsFor(props.definition, active.config) },
      schema,
    );
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-80 bg-black/40" />
        <Dialog.Content
          ref={content}
          onEscapeKeyDown={(e) => {
            if (
              document.querySelector(
                '[data-binding-source-menu],[data-binding-reference-menu],[role=tooltip]',
              )
            )
              e.preventDefault();
          }}
          onPointerDownOutside={(e) => e.preventDefault()}
          className="fixed left-1/2 top-1/2 z-81 flex max-h-[92vh] w-[min(960px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-panel text-foreground shadow-2xl"
          aria-describedby="http-request-description"
        >
          <header className="border-b border-border px-5 py-4">
            <Dialog.Title className="text-sm font-semibold">Configure request</Dialog.Title>
            <Dialog.Description id="http-request-description" className="sr-only">
              Configure an HTTPS request. Done updates the node draft; Save commits the node.
            </Dialog.Description>
          </header>
          <div className="min-h-0 space-y-4 overflow-y-auto p-5">
            <div className="grid gap-3 sm:grid-cols-[140px_1fr]">
              <label className="text-xs">
                Method
                <select
                  aria-label="HTTP method"
                  value={config.method}
                  className={httpControl}
                  onChange={(e) => {
                    if (['GET', 'HEAD'].includes(e.target.value) && config.body.type !== 'NONE')
                      setPendingMethod(e.target.value);
                    else update('method', e.target.value);
                  }}
                >
                  {CallApiMethod.map((method) => (
                    <option key={method}>{method}</option>
                  ))}
                </select>
              </label>
              <div className="text-xs">
                Server origin{' '}
                <InfoTooltip label="Server origin">
                  Literal canonical HTTPS origin, without a trailing slash or path. Runtime blocks
                  private/loopback destinations and verifies TLS. The request originates from the
                  host, not Android.
                </InfoTooltip>
                <input
                  aria-label="Server origin"
                  className={httpControl}
                  value={config.origin}
                  placeholder="https://api.example.com"
                  onChange={(e) => update('origin', e.target.value)}
                />
              </div>
            </div>
            {pendingMethod && (
              <div role="alert" className="rounded border border-warning p-3 text-xs">
                {pendingMethod} requires No body. Keep the previous body temporarily in this dialog?
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      switchBody('NONE');
                      update('method', pendingMethod);
                      setPendingMethod(undefined);
                    }}
                  >
                    Change to No body
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setPendingMethod(undefined)}>
                    Keep current method
                  </Button>
                </div>
              </div>
            )}
            <RequestBinding
              {...fieldProps}
              field="requestPath"
              title="Path"
              stringOnly
              help="Decoded path beginning with one slash, such as /evidence. Configure query fields under Params. All five value sources are supported."
            />
            <div
              role="tablist"
              aria-label="Request sections"
              className="flex flex-wrap gap-1 border-b border-border"
            >
              {tabs.map((value) => (
                <button
                  type="button"
                  key={value}
                  role="tab"
                  aria-selected={tab === value}
                  tabIndex={tab === value ? 0 : -1}
                  onKeyDown={(e) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                    e.preventDefault();
                    const index = tabs.indexOf(value);
                    const next =
                      e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? tabs.length - 1
                          : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                    setTab(tabs[next]);
                    (
                      e.currentTarget.parentElement?.querySelectorAll('[role=tab]')[
                        next
                      ] as HTMLElement
                    )?.focus();
                  }}
                  onClick={() => setTab(value)}
                  className={`px-3 py-2 text-xs ${tab === value ? 'border-b-2 border-primary text-primary' : 'text-muted-foreground'}`}
                >
                  {value}
                  {value === 'Params'
                    ? ` (${config.query.length})`
                    : value === 'Headers'
                      ? ` (${config.headers.length})`
                      : ''}
                  {errorTabs.includes(value) && (
                    <span className="ml-1 text-destructive">
                      · {errorTabs.filter((name) => name === value).length} issues
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div role="tabpanel" aria-label={tab}>
              {tab === 'Params' && (
                <RequestRows
                  {...fieldProps}
                  rows={config.query}
                  onChange={(rows) => update('query', rows)}
                  allocate={allocate}
                />
              )}
              {tab === 'Headers' && (
                <RequestRows
                  {...fieldProps}
                  rows={config.headers}
                  onChange={(rows) => update('headers', rows)}
                  allocate={allocate}
                />
              )}
              {tab === 'Authorization' && (
                <div className="space-y-4">
                  <div className="text-xs">
                    Authorization{' '}
                    <InfoTooltip label="Authorization">
                      Credentials are explicit bindings. Literal credentials are stored in
                      local/Cloud drafts and exports; masking is not encryption. Prefer workflow
                      inputs. Studio and Runtime login tokens are never copied.
                    </InfoTooltip>
                    <select
                      aria-label="Authorization type"
                      className={httpControl}
                      value={config.authorization.type}
                      onChange={(e) => switchAuth(e.target.value as CallApiAuth['type'])}
                    >
                      <option value="NONE">No auth</option>
                      <option value="BEARER">Bearer token</option>
                      <option value="API_KEY">API key</option>
                    </select>
                  </div>
                  {config.authorization.type === 'API_KEY' && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="text-xs">
                        API key name
                        <input
                          aria-label="API key name"
                          className={httpControl}
                          value={config.authorization.name}
                          onChange={(e) =>
                            update('authorization', {
                              ...config.authorization,
                              name: e.target.value,
                            })
                          }
                        />
                      </label>
                      <label className="text-xs">
                        Placement
                        <select
                          aria-label="API key placement"
                          className={httpControl}
                          value={config.authorization.placement}
                          onChange={(e) =>
                            update('authorization', {
                              ...config.authorization,
                              placement: e.target.value,
                            })
                          }
                        >
                          <option value="HEADER">Header</option>
                          <option value="QUERY">Query</option>
                        </select>
                      </label>
                    </div>
                  )}
                  {config.authorization.type !== 'NONE' && (
                    <RequestBinding
                      {...fieldProps}
                      field={config.authorization.inputKey}
                      title="Credential"
                      stringOnly
                    />
                  )}
                </div>
              )}
              {tab === 'Body' && (
                <div className="space-y-4">
                  <div className="text-xs">
                    Body type{' '}
                    <InfoTooltip label="Body type">
                      GET/HEAD use No body. Other methods support JSON, URL-encoded forms and
                      managed artifact multipart uploads. Inactive modes are kept only until Done or
                      Cancel.
                    </InfoTooltip>
                    <select
                      aria-label="Body type"
                      className={httpControl}
                      disabled={['GET', 'HEAD'].includes(config.method)}
                      value={config.body.type}
                      onChange={(e) => switchBody(e.target.value as CallApiBody['type'])}
                    >
                      {['NONE', 'JSON', 'FORM', 'MULTIPART'].map((type) => (
                        <option key={type} value={type}>
                          {type === 'NONE'
                            ? 'No body'
                            : type === 'FORM'
                              ? 'Form'
                              : type === 'MULTIPART'
                                ? 'Multipart'
                                : type}
                        </option>
                      ))}
                    </select>
                  </div>
                  <RequestBodyEditor
                    {...fieldProps}
                    key={config.body.type}
                    body={config.body}
                    onChange={(body) => update('body', body)}
                    allocate={allocate}
                    onInvalid={setJsonInvalid}
                    jsonText={jsonText}
                    onJsonText={setJsonText}
                  />
                </div>
              )}
            </div>
            <details className="rounded border border-border p-3 text-xs">
              <summary>
                Safe request preview{' '}
                <InfoTooltip label="Safe request preview">
                  Shows structure only. All values are masked; no network call or live value
                  resolution occurs.
                </InfoTooltip>
              </summary>
              <pre className="mt-2 whitespace-pre-wrap break-all">
                {JSON.stringify(
                  {
                    method: config.method,
                    origin: isCallApiOrigin(config.origin)
                      ? config.origin
                      : '[invalid server origin]',
                    path: '[configured value]',
                    params: config.query.map((row) => ({ name: row.name, value: '[masked]' })),
                    headers: config.headers.map((row) => ({ name: row.name, value: '[masked]' })),
                    authorization: config.authorization.type,
                    body: { type: config.body.type, values: '[masked]' },
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
            {notice && (
              <p className="rounded bg-warning/10 p-3 text-xs text-warning">
                Done keeps only the selected authorization and body. Inactive alternatives will be
                discarded. Continue editing to restore another mode before applying.
              </p>
            )}
            {errors.length > 0 && (
              <div role="alert" className="space-y-1 text-xs text-destructive">
                {errors.map((message) => (
                  <p key={message}>{message}</p>
                ))}
              </div>
            )}
          </div>
          <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
            <Button variant="ghost" onClick={props.onCancel}>
              Cancel
            </Button>
            {stale && (
              <p role="alert" className="mr-auto text-xs text-destructive">
                This node changed. Cancel and reopen the configuration.
              </p>
            )}
            <Button onClick={finish} disabled={stale || Boolean(pendingMethod)}>
              Done
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
