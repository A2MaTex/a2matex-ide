import { z } from 'zod';

import { PrivateSharingError } from '@application/private-sharing/private-sharing.error';

const uuid = z.string().uuid();
const isoWithOffset = z.string().datetime({ offset: true });

export const startBuildSchema = z
  .object({
    changelog: z.string().max(2000).optional(),
    projectId: uuid,
    sourceDraftVersion: z.number().int().positive(),
  })
  .strict();

export const sendInvitationSchema = z
  .object({
    email: z.string().trim().min(3).max(320).email(),
    expiresAt: isoWithOffset,
    productId: uuid,
    startsAt: isoWithOffset,
  })
  .strict();

export const listEntitlementsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
    productId: uuid,
  })
  .strict();

export const revokeEntitlementSchema = z
  .object({
    entitlementId: uuid,
    productId: uuid,
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const idSchema = uuid;

export function parseInput<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new PrivateSharingError(
      'PRIVATE_INVALID_INPUT',
      `${label} is invalid: ${parsed.error.issues[0]?.path.join('.') || 'value'}.`,
      false,
      undefined,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

/** `startsAt < expiresAt` và `expiresAt` chưa nằm trong quá khứ (mục 3.1). */
export function assertInvitationPeriod(startsAt: string, expiresAt: string, now: number) {
  const start = Date.parse(startsAt);
  const end = Date.parse(expiresAt);
  if (!(end > start) || end <= now) {
    throw new PrivateSharingError(
      'PRIVATE_PERIOD_INVALID',
      'The invitation must end after it starts and cannot end in the past.',
      false,
    );
  }
}
