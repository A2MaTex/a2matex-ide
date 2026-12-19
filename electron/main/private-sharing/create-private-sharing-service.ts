import type { MainAuthSession } from '@application/auth/auth-session';
import {
  PrivateSharingService,
  type PrivateSharingClient,
} from '@application/private-sharing/private-sharing';
import { createPrivateSharingApi } from '@electron/main/api/private-sharing.api';

export function createPrivateSharingService(input: {
  auth: MainAuthSession;
}): PrivateSharingClient {
  return new PrivateSharingService(createPrivateSharingApi(), input.auth);
}
