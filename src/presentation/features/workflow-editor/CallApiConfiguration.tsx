import { useState } from 'react';
import type { JsonValue } from '@shared/types/json-value';
import type {
  NodeConfigurationDraft,
  NodeConfigurationIssue,
} from '@domain/workflow/node-configuration-draft';
import { bindingInputsFor, outputSchemaFor } from '@domain/workflow/node-definition';
import {
  isCallApiOrigin,
  callApiRequestConfig,
  newCallApiConfig,
  type CallApiResponseField,
} from '@domain/workflow/call-api';
import { Button } from '@presentation/components/ui/button';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { SchemaValueField } from './SchemaValueField';
import { CallApiRequestDialog } from './CallApiRequestDialog';
import { httpControl, type RequestFieldProps } from './CallApiRequestFields';

type Props = Omit<RequestFieldProps, 'config' | 'bindings' | 'setBinding' | 'addInput'> & {
  draft: NodeConfigurationDraft;
  disabled: boolean;
  issues: readonly NodeConfigurationIssue[];
  onChange(draft: NodeConfigurationDraft, schema: JsonValue): void;
};
export function CallApiConfiguration(props: Props) {
  const [open, setOpen] = useState(false);
  const config = callApiRequestConfig(props.draft.config);
  const responseRows = Array.isArray(props.draft.config.responseFields)
    ? props.draft.config.responseFields
    : [];
  const update = (field: string, value: JsonValue | undefined) => {
    const next = { ...props.draft.config };
    if (value === undefined) delete next[field];
    else next[field] = value;
    props.onChange(
      { ...props.draft, config: next, bindingInputs: bindingInputsFor(props.definition, next) },
      props.inputSchema,
    );
  };
  const replaceRow = (index: number, value: JsonValue) =>
    update(
      'responseFields',
      responseRows.map((row, i) => (i === index ? value : row)),
    );
  const outputs = outputSchemaFor(props.definition, props.draft.config);
  const body = config?.body;
  const uploads =
    body?.type === 'MULTIPART' && body.fields.some((field) => field.type === 'ARTIFACT');
  return (
    <fieldset disabled={props.disabled} className="space-y-4 pb-4">
      <section className="space-y-2">
        <h3 className="flex items-center gap-1 text-[13px] font-semibold">
          Request{' '}
          <InfoTooltip label="Request">
            Configure a request sent by the Runtime host. Done changes this draft; Save commits the
            node. Use Test Run to execute on selected devices.
          </InfoTooltip>
        </h3>
        {config ? (
          <div className='text-sm'>
            <p className="break-all text-xs">
              {config.method} ·{' '}
              {isCallApiOrigin(config.origin) ? config.origin : 'Set server origin'}
            </p>
            <p className="text-xs text-muted-foreground py-2">
              {props.draft.bindings.requestPath?.kind === 'LITERAL'
                ? String(props.draft.bindings.requestPath.value ?? '')
                : 'Bound path'}
            </p>
            <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
              Configure request
            </Button>
          </div>
        ) : (
          <>
            <p className="text-xs text-destructive">
              The saved request is incomplete or unsupported. Initialize a replacement explicitly;
              saved data remains until Save.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                props.onChange(
                  {
                    ...props.draft,
                    config: newCallApiConfig(),
                    bindings: { requestPath: { kind: 'LITERAL', value: '/' } },
                  },
                  props.inputSchema,
                )
              }
            >
              Initialize request
            </Button>
          </>
        )}
        <div className="rounded border border-border bg-primary/5 px-3 py-2 text-xs">
          External access ·{' '}
          {config && isCallApiOrigin(config.origin) ? config.origin : 'Server not configured'}
          {uploads ? ' · Uploads artifacts' : ''}
        </div>
      </section>
      <details className="rounded border border-border p-3">
        <summary className="text-xs font-medium">
          Response handling{' '}
          <InfoTooltip label="Response handling">
            Fail on non-2xx uses the error policy. Return status permits Switch routing. Required
            JSON fields can still fail extraction; the bounded preview is not the complete JSON
            response.
          </InfoTooltip>
        </summary>
        <div className="mt-3 space-y-4">
          <label className="block text-xs">
            HTTP status policy
            <select
              aria-label="HTTP status policy"
              className={httpControl}
              value={
                typeof props.draft.config.responseMode === 'string'
                  ? props.draft.config.responseMode
                  : ''
              }
              onChange={(e) => update('responseMode', e.target.value)}
            >
              <option value="REQUIRE_2XX">Fail on non-2xx</option>
              <option value="RETURN_STATUS">Return status for workflow routing</option>
            </select>
          </label>
          <h4 className="flex items-center gap-1 text-xs font-medium">
            Extract JSON fields{' '}
            <InfoTooltip label="Extract JSON fields">
              Use a JSON Pointer such as /data/accessToken or /items/0/id. Required values must
              exist and match the type. Missing/null optional paths use the typed default. Outputs
              stay in RAM and are not restored from history.
            </InfoTooltip>
          </h4>
          {responseRows.map((raw, index) => {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw))
              return (
                <div key={index} className="text-xs text-destructive">
                  Unsupported output row
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      update(
                        'responseFields',
                        responseRows.filter((_, i) => i !== index),
                      )
                    }
                  >
                    Remove
                  </Button>
                </div>
              );
            const row = raw as unknown as CallApiResponseField;
            const change = (field: string, value: JsonValue) =>
              replaceRow(index, { ...raw, [field]: value });
            return (
              <div key={index} className="space-y-2 rounded border border-border p-3">
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1 text-xs">
                    Output name
                    <input
                      aria-label={`Output ${index + 1} name`}
                      value={row.name ?? ''}
                      className={httpControl}
                      onChange={(e) => change('name', e.target.value)}
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove output ${index + 1}`}
                    onClick={() =>
                      update(
                        'responseFields',
                        responseRows.filter((_, i) => i !== index),
                      )
                    }
                  >
                    Remove
                  </Button>
                </div>
                <label className="block text-xs">
                  JSON Pointer
                  <input
                    aria-label={`Output ${index + 1} pointer`}
                    className={httpControl}
                    value={row.pointer ?? ''}
                    placeholder="/data/accessToken"
                    onChange={(e) => change('pointer', e.target.value)}
                  />
                </label>
                <label className="block text-xs">
                  Type
                  <select
                    aria-label={`Output ${index + 1} type`}
                    className={httpControl}
                    value={row.type ?? ''}
                    onChange={(e) => change('type', e.target.value)}
                  >
                    {['string', 'integer', 'number', 'boolean'].map((type) => (
                      <option key={type}>{type}</option>
                    ))}
                  </select>
                </label>
                <label className="flex gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={row.required === true}
                    onChange={(e) => {
                      const next: Record<string, JsonValue> = {
                        ...raw,
                        required: e.target.checked,
                      };
                      if (e.target.checked) delete next.defaultValue;
                      else
                        next.defaultValue =
                          row.type === 'boolean' ? false : row.type === 'string' ? '' : 0;
                      replaceRow(index, next);
                    }}
                  />
                  Required
                </label>
                {!row.required && ['string', 'integer', 'number', 'boolean'].includes(row.type) && (
                  <SchemaValueField
                    id={`http-output-default-${index}`}
                    allowEmptyText
                    name="defaultValue"
                    schema={{ type: row.type, title: 'Default' }}
                    value={row.defaultValue}
                    errors={[]}
                    onChange={(value) => {
                      const next = { ...raw };
                      if (value === undefined) delete next.defaultValue;
                      else next.defaultValue = value;
                      replaceRow(index, next);
                    }}
                  />
                )}
              </div>
            );
          })}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              update('responseFields', [
                ...responseRows,
                { name: '', pointer: '', type: 'string', required: true },
              ])
            }
          >
            Add response field
          </Button>
        </div>
      </details>
      <section className="space-y-2">
        <h3 className="flex items-center gap-1 text-xs font-semibold">
          Outputs{' '}
          <InfoTooltip label="HTTP outputs">
            Use these values as Node output sources in later nodes, including Set Variable and
            Switch. responseText and extracted values stay in execution RAM after confirmed success;
            monitoring shows only safe metrics.
          </InfoTooltip>
        </h3>
        <ul className="space-y-1 text-xs text-muted-foreground">
          {Object.entries(outputs?.properties ?? {}).map(([name, schema]) => (
            <li key={name}>
              <code>{name}</code> · {schema.type}
            </li>
          ))}
        </ul>
      </section>
      {props.issues
        .filter((issue) => issue.storage === 'config' || issue.storage === 'binding')
        .map((issue, index) => (
          <p key={index} className="text-xs text-destructive">
            {issue.message}
          </p>
        ))}
      {open && config && (
        <CallApiRequestDialog
          {...props}
          onCancel={() => setOpen(false)}
          onDone={(draft, schema) => {
            props.onChange(draft, schema);
            setOpen(false);
          }}
        />
      )}
    </fieldset>
  );
}
