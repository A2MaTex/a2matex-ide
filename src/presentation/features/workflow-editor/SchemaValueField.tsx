import type { FieldValueSchema } from '@domain/schema/object-value-schema';
import type { JsonValue } from '@shared/types/json-value';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { fieldGuide } from '@presentation/features/workflow-editor/inspector-guidance';

interface SchemaValueFieldProps {
  id: string;
  name: string;
  schema: FieldValueSchema;
  value: JsonValue | undefined;
  errors: readonly string[];
  onChange(value: JsonValue | undefined): void;
  /** The caller already shows the field name (binding fields). */
  hideLabel?: boolean;
  placeholder?: string;
  /** Preserve a numeric draft's raw text while its parent owns validation. */
  numericEdit?: { text: string; onChange(text: string): void };
  nodeType?: string;
  secret?: boolean;
  allowEmptyText?: boolean;
}

function titleFromName(name: string) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (character) => character.toUpperCase());
}

function enumLabel(value: string) {
  return value
    .replace(/^KEYCODE_/, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function SchemaValueField({
  id,
  name,
  schema,
  value,
  errors,
  onChange,
  hideLabel = false,
  placeholder,
  numericEdit,
  nodeType,
  secret = false,
  allowEmptyText = false,
}: SchemaValueFieldProps) {
  const inputClass =
    (hideLabel ? '' : 'mt-1.5 ') +
    'h-9 w-full rounded-md border bg-background px-2.5 text-xs outline-none focus:border-primary ' +
    (errors.length > 0 ? 'border-destructive' : 'border-border');
  return (
    <div className="text-sm">
      <div className={hideLabel ? 'sr-only' : 'flex items-center gap-1 text-xs font-medium'}>
        <label htmlFor={id}>{schema.title ?? titleFromName(name)}</label>
        {!hideLabel ? (
          <InfoTooltip label={schema.title ?? titleFromName(name)}>
            {fieldGuide(name, schema, nodeType)}
          </InfoTooltip>
        ) : null}
      </div>
      {schema.type === 'string' && schema.enum ? (
        <select
          id={id}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value || undefined)}
          className={inputClass}
        >
          <option value="">Select…</option>
          {schema.enum.map((option) => (
            <option key={option} value={option}>
              {enumLabel(option)}
            </option>
          ))}
        </select>
      ) : schema.type === 'boolean' ? (
        <label className="mt-2 flex items-center gap-2 text-[10px]">
          <input
            id={id}
            type="checkbox"
            checked={typeof value === 'boolean' ? value : (schema.default ?? false)}
            onChange={(event) => onChange(event.target.checked)}
          />
          Enabled
        </label>
      ) : (
        <input
          id={id}
          type={
            !numericEdit && (schema.type === 'integer' || schema.type === 'number')
              ? 'number'
              : secret
                ? 'password'
                : 'text'
          }
          aria-invalid={errors.length > 0}
          inputMode={numericEdit ? 'decimal' : undefined}
          value={numericEdit ? numericEdit.text : value === undefined ? '' : String(value)}
          placeholder={placeholder}
          min={schema.type === 'integer' || schema.type === 'number' ? schema.minimum : undefined}
          max={schema.type === 'integer' || schema.type === 'number' ? schema.maximum : undefined}
          minLength={schema.type === 'string' ? schema.minLength : undefined}
          maxLength={schema.type === 'string' ? schema.maxLength : undefined}
          pattern={schema.type === 'string' ? schema.pattern : undefined}
          onChange={(event) => {
            if (numericEdit) return numericEdit.onChange(event.target.value);
            if (!event.target.value)
              return onChange(allowEmptyText && schema.type === 'string' ? '' : undefined);
            if (schema.type === 'integer' || schema.type === 'number') {
              const number = Number(event.target.value);
              return onChange(
                schema.type === 'integer'
                  ? Number.isSafeInteger(number)
                    ? number
                    : undefined
                  : Number.isFinite(number)
                    ? number
                    : undefined,
              );
            }
            onChange(event.target.value);
          }}
          className={inputClass}
        />
      )}
      {errors.map((message) => (
        <p key={message} className="mt-1 text-[10px] text-destructive">
          {message}
        </p>
      ))}
    </div>
  );
}
