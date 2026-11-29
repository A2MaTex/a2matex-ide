import { createStore } from 'zustand/vanilla';

import type {
  ProjectMergeClient,
  ProjectMergeSession,
  ResolveProjectMergeInput,
} from '@application/project/project-merge.types';

export interface ProjectMergeStoreState {
  error: string | null;
  session: ProjectMergeSession | null;
  status: 'cancelling' | 'idle' | 'loading' | 'resolving' | 'saving-local' | 'syncing';
  cancel(): Promise<boolean>;
  clear(): void;
  load(sessionId: string): Promise<ProjectMergeSession | null>;
  resolve(input: Omit<ResolveProjectMergeInput, 'sessionId'>): Promise<boolean>;
  saveLocal(): Promise<boolean>;
  sync(): Promise<boolean>;
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'Merge operation failed';
}

export function createProjectMergeStore(client: ProjectMergeClient) {
  return createStore<ProjectMergeStoreState>((set, get) => ({
    error: null,
    session: null,
    status: 'idle',
    async load(sessionId) {
      set({ error: null, status: 'loading' });
      try {
        const session = await client.getMerge(sessionId);
        set({ session, status: 'idle' });
        return session;
      } catch (error) {
        set({ error: messageOf(error), status: 'idle' });
        return null;
      }
    },
    async resolve(input) {
      const current = get().session;
      if (!current) return false;
      set({ error: null, status: 'resolving' });
      try {
        const session = await client.resolveMerge({ ...input, sessionId: current.id });
        set({ session, status: 'idle' });
        return true;
      } catch (error) {
        set({ error: messageOf(error), status: 'idle' });
        return false;
      }
    },
    async saveLocal() {
      const current = get().session;
      if (!current) return false;
      set({ error: null, status: 'saving-local' });
      try {
        const session = await client.saveMergedLocally(current.id);
        set({ session, status: 'idle' });
        return true;
      } catch (error) {
        set({ error: messageOf(error), status: 'idle' });
        return false;
      }
    },
    async sync() {
      const current = get().session;
      if (!current) return false;
      set({ error: null, status: 'syncing' });
      try {
        const session = await client.syncMerged(current.id);
        set({ session, status: 'idle' });
        return true;
      } catch (error) {
        try {
          const session = await client.getMerge(current.id);
          set({ error: messageOf(error), session, status: 'idle' });
        } catch {
          set({ error: messageOf(error), status: 'idle' });
        }
        return false;
      }
    },
    async cancel() {
      const current = get().session;
      if (!current) return false;
      set({ error: null, status: 'cancelling' });
      try {
        await client.cancelMerge(current.id);
        set({ session: { ...current, status: 'cancelled' }, status: 'idle' });
        return true;
      } catch (error) {
        set({ error: messageOf(error), status: 'idle' });
        return false;
      }
    },
    clear() {
      set({ error: null, session: null, status: 'idle' });
    },
  }));
}
