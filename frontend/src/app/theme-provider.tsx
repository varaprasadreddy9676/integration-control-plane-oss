import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { DefinedTheme } from '@astryxdesign/core/theme';
import { ConfigProvider, App as AntdApp } from '@/components/common/LegacyAntdControls';
import { Theme as AstryxTheme } from '@astryxdesign/core/theme';
import { useEffect } from 'react';
import { getAntdTheme } from '../design-system/theme';
import {
  DEFAULT_PACK,
  THEME_PACKS,
  isThemePackId,
  type ThemePackId,
} from '../design-system/theme/packs';

type ThemeMode = 'light' | 'dark';
interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggleMode: () => void;
  pack: ThemePackId;
  setPack: (pack: ThemePackId) => void;
  /** The pack's theme object, so token readers follow the active pack. */
  theme: DefinedTheme;
}

const ThemeModeContext = createContext<ThemeContextValue | undefined>(undefined);

const MODE_KEY = 'themeMode';
const PACK_KEY = 'uiPack';

const readPack = (): ThemePackId => {
  if (typeof window === 'undefined') return DEFAULT_PACK;
  const stored = window.localStorage.getItem(PACK_KEY);
  return isThemePackId(stored) ? stored : DEFAULT_PACK;
};

export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const [mode, setMode] = useState<ThemeMode>(() =>
    localStorage.getItem(MODE_KEY) === 'dark' ? 'dark' : 'light'
  );
  const [pack, setPackState] = useState<ThemePackId>(readPack);
  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    // Retire the old visual overrides without touching organization branding.
    for (const key of ['uiAccent', 'uiCorners', 'density']) localStorage.removeItem(key);
  }, []);

  useEffect(() => {
    localStorage.setItem(PACK_KEY, pack);
    document.documentElement.dataset.themePack = pack;
  }, [pack]);

  const theme = THEME_PACKS[pack].theme;

  const value = useMemo(
    () => ({
      mode,
      setMode,
      toggleMode: () => setMode((prev) => (prev === 'light' ? 'dark' : 'light')),
      pack,
      setPack: setPackState,
      theme,
    }),
    [mode, pack, theme]
  );

  return (
    <ThemeModeContext.Provider value={value}>
      <AstryxTheme theme={theme} mode={mode}>
        <ConfigProvider theme={getAntdTheme(mode, theme)} componentSize="middle" variant="outlined">
          <AntdApp>{children}</AntdApp>
        </ConfigProvider>
      </AstryxTheme>
    </ThemeModeContext.Provider>
  );
};

export const useThemeMode = () => {
  const ctx = useContext(ThemeModeContext);
  if (!ctx) {
    throw new Error('useThemeMode must be used inside ThemeProvider');
  }
  return ctx;
};
