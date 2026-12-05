import { z } from 'zod';

import { MAX_NODE_MESSAGE_UTF8_BYTES, type WorkflowNodeMessages } from '@domain/project/project';

export function nodeMessageBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export const nodeMessageSchema = z
  .string()
  .refine(
    (text) =>
      !text.includes('\u0000') &&
      !/[\uD800-\uDFFF]/u.test(text) &&
      nodeMessageBytes(text) <= MAX_NODE_MESSAGE_UTF8_BYTES,
    {
      message: `Use valid Unicode without NUL and at most ${MAX_NODE_MESSAGE_UTF8_BYTES} UTF-8 bytes.`,
    },
  );

export const nodeMessagesSchema = z
  .object({
    success: nodeMessageSchema.optional(),
    failure: nodeMessageSchema.optional(),
  })
  .strict();

export function canonicalNodeMessages(
  value: WorkflowNodeMessages | undefined,
): WorkflowNodeMessages | undefined {
  if (value === undefined) return undefined;
  const parsed = nodeMessagesSchema.parse(value);
  const messages = {
    ...(parsed.success ? { success: parsed.success } : {}),
    ...(parsed.failure ? { failure: parsed.failure } : {}),
  };
  return Object.keys(messages).length ? messages : undefined;
}
