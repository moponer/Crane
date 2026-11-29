import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { NAV_DIMENSIONS } from './constants';

export const MIN_NAV_WIDTH = 160;
export const MAX_NAV_WIDTH = 400;

interface NavigationContextValue {
  isNavExpanded: boolean;
  setIsNavExpanded: (expanded: boolean) => void;
  navWidth: number;
  setNavWidth: (width: number) => void;
}

const NavigationContext = createContext<NavigationContextValue | null>(null);

export const useNavigationContext = () => {
  const context = useContext(NavigationContext);
  if (!context) {
    throw new Error('useNavigationContext must be used within NavigationProvider');
  }
  return context;
};

export const useNavigationContextSafe = () => {
  return useContext(NavigationContext);
};

interface NavigationProviderProps {
  children: ReactNode;
}

export const NavigationProvider: React.FC<NavigationProviderProps> = ({ children }) => {
  // 会话栏默认展开（产品决定）；会话内可手动收起，但每次启动回到展开态，
  // 不再读写 localStorage（旧键 navigation_expanded 作废）。
  const [isNavExpanded, setIsNavExpandedState] = useState<boolean>(true);

  const setIsNavExpanded = useCallback((expanded: boolean) => {
    setIsNavExpandedState(expanded);
  }, []);

  const [navWidth, setNavWidthState] = useState<number>(() => {
    const stored = localStorage.getItem('navigation_width');
    if (stored) {
      const parsed = parseInt(stored, 10);
      if (!isNaN(parsed) && parsed >= MIN_NAV_WIDTH && parsed <= MAX_NAV_WIDTH) {
        return parsed;
      }
    }
    return NAV_DIMENSIONS.NAV_WIDTH;
  });

  const setNavWidth = useCallback((width: number) => {
    const clamped = Math.min(MAX_NAV_WIDTH, Math.max(MIN_NAV_WIDTH, width));
    setNavWidthState(clamped);
    localStorage.setItem('navigation_width', String(clamped));
  }, []);

  const isNavExpandedRef = useRef(isNavExpanded);
  useEffect(() => {
    isNavExpandedRef.current = isNavExpanded;
  }, [isNavExpanded]);

  useEffect(() => {
    const handleToggleNavigation = () => {
      setIsNavExpanded(!isNavExpandedRef.current);
    };
    window.electron.on('toggle-navigation', handleToggleNavigation);
    return () => {
      window.electron.off('toggle-navigation', handleToggleNavigation);
    };
  }, [setIsNavExpanded]);


  const value: NavigationContextValue = {
    isNavExpanded,
    setIsNavExpanded,
    navWidth,
    setNavWidth,
  };

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
};
