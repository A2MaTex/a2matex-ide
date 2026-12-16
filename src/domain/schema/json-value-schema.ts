import { z } from 'zod';

import type { JsonValue } from '@shared/types/json-value';

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

/** Validate JSON without dropping own template keys such as __proto__. */
export const jsonObjectValueSchema = z
  .unknown()
  .transform((raw, context): Record<string, JsonValue> => {
    const parsed = z.record(z.string(), jsonValueSchema).safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      return z.NEVER;
    }
    return structuredClone(raw) as Record<string, JsonValue>;
  });
