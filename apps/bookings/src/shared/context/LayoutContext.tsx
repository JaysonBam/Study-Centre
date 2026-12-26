import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

type LayoutContextType = {
  open: boolean;
  mobileOpen: boolean;
  drawerWidth: number;
  onToggle: () => void;
  setHeaderContent: (content: React.ReactNode) => void;
};

const LayoutContext = createContext<LayoutContextType | undefined>(undefined);
const HeaderContentContext = createContext<React.ReactNode>(null);

export function LayoutProvider({
  children,
  initialOpen = false,
  initialDrawerWidth = 280,
}: {
  children: React.ReactNode;
  initialOpen?: boolean;
  initialDrawerWidth?: number;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [headerContent, setHeaderContent] = useState<React.ReactNode>(null);

  const onToggle = useCallback(() => setOpen((s) => !s), []);

  const value = useMemo<LayoutContextType>(
    () => ({
      open,
      mobileOpen: false,
      drawerWidth: initialDrawerWidth,
      onToggle,
      setHeaderContent,
    }),
    [open, initialDrawerWidth, onToggle],
  );

  return (
    <LayoutContext.Provider value={value}>
      <HeaderContentContext.Provider value={headerContent}>{children}</HeaderContentContext.Provider>
    </LayoutContext.Provider>
  );
}

export function useLayout() {
  const ctx = useContext(LayoutContext);
  if (!ctx) throw new Error('useLayout must be used within LayoutProvider');
  return ctx;
}

export function useHeaderContent() {
  return useContext(HeaderContentContext);
}

export default LayoutContext;
