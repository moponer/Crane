import { createContext, useCallback, useContext, useMemo, useState } from 'react';

interface PreviewPanelContextValue {
  isOpen: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

const PreviewPanelContext = createContext<PreviewPanelContextValue | null>(null);

export function PreviewPanelProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setOpenState] = useState(false);
  const setOpen = useCallback((open: boolean) => setOpenState(open), []);
  const toggle = useCallback(() => setOpenState((open) => !open), []);
  const value = useMemo(() => ({ isOpen, setOpen, toggle }), [isOpen, setOpen, toggle]);
  return <PreviewPanelContext.Provider value={value}>{children}</PreviewPanelContext.Provider>;
}

export function usePreviewPanel(): PreviewPanelContextValue {
  const context = useContext(PreviewPanelContext);
  if (!context) {
    throw new Error('usePreviewPanel must be used within PreviewPanelProvider');
  }
  return context;
}
