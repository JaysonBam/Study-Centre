import { BrowserRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { FeedbackProvider } from '@/shared/context/FeedbackProvider';
import { ThemeProvider } from '@/shared/context/ThemeProvider';

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <FeedbackProvider>{children}</FeedbackProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}
