import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { subscribeToAuthChanges } from '@/api/auth';
import { clearGoogleProviderTokens } from '@/api/gmail/client';
import { resetGmailInbox } from '@/features/gmail/state/gmailInboxStore';
import { clearReadSnapshots } from '@/shared/lib/persistentReads';

export function AuthGuard({
  children,
  waitForReady,
}: {
  children: ReactNode;
  waitForReady: () => Promise<unknown>;
}) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    let generation = 0;
    clearGoogleProviderTokens();
    const subscription = subscribeToAuthChanges((_event, session) => {
      const request = ++generation;
      if (!session) {
        setAuthenticated(false);
        setLoading(false);
        resetGmailInbox();
        clearGoogleProviderTokens();
        void clearReadSnapshots();
        return;
      }

      const reveal = () => {
        if (request !== generation) return;
        setAuthenticated(true);
        setLoading(false);
      };

      void waitForReady().then(reveal, reveal);
    });

    return () => {
      generation++;
      subscription.unsubscribe();
    };
  }, [waitForReady]);

  if (loading) return null;

  if (!authenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}
