import { useEffect, useSyncExternalStore } from 'react';
import { subscribeToAuthChanges } from '@/api/auth';
import {
  getGmailInboxState,
  subscribeGmailInbox,
  refreshGmailInbox,
  resetGmailInbox,
  gmailInboxRefreshIntervalMs,
} from '../state/gmailInboxStore';

export const useGmailInbox = () => useSyncExternalStore(subscribeGmailInbox, getGmailInboxState);

// Mounted once for the signed-in workspace, including time spent away from Home.
export const useGmailInboxRefresh = (options?: { defer?: boolean }) => {
  const defer = options?.defer ?? false;
  useEffect(() => {
    if (defer) return;
    void refreshGmailInbox(true);
  }, [defer]);

  useEffect(() => {
    const check = () => {
      void refreshGmailInbox(true);
    };
    const timer = window.setInterval(() => {
      void refreshGmailInbox();
    }, gmailInboxRefreshIntervalMs);
    window.addEventListener('focus', check);
    const subscription = subscribeToAuthChanges((event) => {
      if (event === 'SIGNED_OUT') resetGmailInbox();
      else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') check();
    });
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      subscription.unsubscribe();
    };
  }, []);
};
