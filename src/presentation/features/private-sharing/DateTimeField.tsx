import { CalendarDays } from 'lucide-react';
import { useRef, useState } from 'react';

import {
  localInputToText,
  textToLocalInput,
} from '@presentation/features/private-sharing/private-build-presentation';

interface DateTimeFieldProps {
  disabled?: boolean;
  id: string;
  label: string;
  onChange(value: string): void;
  /** `YYYY-MM-DDTHH:mm` (giờ máy); chuỗi rỗng nếu chưa hợp lệ. */
  value: string;
}

/** Ô nhập ngày giờ `dd/mm/yyyy HH:mm` cố định, kèm lịch chọn của hệ điều hành. */
export function DateTimeField({ disabled, id, label, onChange, value }: DateTimeFieldProps) {
  const [text, setText] = useState(() => localInputToText(value));
  const pickerRef = useRef<HTMLInputElement>(null);

  const invalid = text.trim() !== '' && textToLocalInput(text) === '';

  return (
    <div>
      <label htmlFor={id} className="text-sm text-muted-foreground">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="dd/mm/yyyy HH:mm"
          value={text}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(event) => {
            setText(event.target.value);
            onChange(textToLocalInput(event.target.value));
          }}
          className="h-9 w-full rounded-md border border-border bg-background px-3 pr-9 text-sm tabular-nums outline-none focus:border-primary aria-invalid:border-destructive disabled:opacity-60"
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-label={`Pick ${label.toLowerCase()} from calendar`}
          onClick={() => pickerRef.current?.showPicker?.()}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <CalendarDays className="size-4" />
        </button>
        <input
          ref={pickerRef}
          type="datetime-local"
          tabIndex={-1}
          aria-hidden="true"
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setText(localInputToText(event.target.value));
          }}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px w-full opacity-0"
        />
      </div>
    </div>
  );
}
