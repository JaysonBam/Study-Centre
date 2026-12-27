import { useSyncExternalStore } from 'react';
import { getAuthSession, subscribeToAuthChanges } from '@/api/auth';
import type { Project } from '@/api/projectTypes';
import {
  canUseProjectGmailThread,
  GMAIL_THREAD_ACCOUNT_MISMATCH,
} from '@/features/gmail/model/gmailThreadOwnership';

export { GMAIL_THREAD_ACCOUNT_MISMATCH } from '@/features/gmail/model/gmailThreadOwnership';

type AuthEmailSnapshot = {
  accountEmail: string | null;
  resolved: boolean;
};

let authSnapshot: AuthEmailSnapshot = { accountEmail: null, resolved: false };
const authListeners = new Set<() => void>();
let authSubscription: { unsubscribe: () => void } | null = null;

const setAuthEmailSnapshot = (accountEmail: string | null) => {
  if (authSnapshot.resolved && authSnapshot.accountEmail === accountEmail) return;
  authSnapshot = { accountEmail, resolved: true };
  authListeners.forEach((listener) => listener());
};

const ensureAuthEmailSubscription = () => {
  if (authSubscription) return;
  let authEventReceived = false;
  authSubscription = subscribeToAuthChanges((_event, session) => {
    authEventReceived = true;
    setAuthEmailSnapshot(session?.user.email || null);
  });
  void getAuthSession()
    .then(({ data }) => {
      if (authSubscription && !authEventReceived) setAuthEmailSnapshot(data.session?.user.email || null);
    })
    .catch(() => {
      if (authSubscription && !authEventReceived && !authSnapshot.resolved) setAuthEmailSnapshot(null);
    });
};

const subscribeAuthEmail = (listener: () => void) => {
  authListeners.add(listener);
  ensureAuthEmailSubscription();
  return () => {
    authListeners.delete(listener);
  };
};

const getAuthEmailSnapshot = () => authSnapshot;

export const assertProjectGmailThreadAccess = async (
  project: Pick<Project, 'gmailThreadId' | 'gmailAccountEmail'>,
) => {
  const { data, error } = await getAuthSession();
  if (error) throw new Error(error.message);
  if (!canUseProjectGmailThread(project, data.session?.user.email)) {
    throw new Error(GMAIL_THREAD_ACCOUNT_MISMATCH);
  }
};

export const useProjectGmailThreadAccess = (
  project: Pick<Project, 'gmailThreadId' | 'gmailAccountEmail'>,
) => {
  const { accountEmail, resolved } = useSyncExternalStore(
    subscribeAuthEmail,
    getAuthEmailSnapshot,
    getAuthEmailSnapshot,
  );

  return {
    canUseGmail: resolved && canUseProjectGmailThread(project, accountEmail),
    resolved,
  };
};
