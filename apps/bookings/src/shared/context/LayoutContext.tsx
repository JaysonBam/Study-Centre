import React, { createContext, useContext, useState } from 'react';

type LayoutContextType = {
  open: boolean;
  drawerWidth: number;
  headerContent: React.ReactNode;
  onToggle: () => void;
  setHeaderContent: (content: React.ReactNode) => void;
};

const LayoutContext = createContext<LayoutContextType | undefined>(undefined);

export function LayoutProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [headerContent, setHeaderContent] = useState<React.ReactNode>(null);

  const onToggle = () => setOpen((s) => !s);

  const value: LayoutContextType = {
    open,
    drawerWidth: 280,
    headerContent,
    onToggle,
    setHeaderContent,
  };

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

export function useLayout() {
  const ctx = useContext(LayoutContext);
  if (!ctx) throw new Error('useLayout must be used within LayoutProvider');
  return ctx;
}
