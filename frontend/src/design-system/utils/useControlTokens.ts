import { useMemo } from 'react';
import { resolveThemeTokens } from '@astryxdesign/core/theme/tokens';
import { useThemeMode } from '../../app/theme-provider';
import { resolveThemeToken } from '../theme/resolve-theme-token';

/**
 * The active theme's control values, resolved to plain colours and pixel numbers for inline styles and
 * for colour arithmetic, which cannot read CSS variables.
 */
export const useControlTokens = () => {
  const { mode, theme } = useThemeMode();

  return useMemo(() => {
    const tokens = resolveThemeTokens(theme, { mode }) as Record<string, string>;
    const localTokens = (theme.localTokens ?? {}) as Record<string, string | [string, string]>;
    const value = (name: string) => resolveThemeToken(tokens[name] || localTokens[name], mode) || '';
    const pixels = (name: string) => Number.parseFloat(value(name));
    const text = value('--color-text-primary');

    return {
      colorText: text,
      colorTextBase: text,
      colorTextSecondary: value('--color-text-secondary'),
      colorTextDisabled: value('--color-text-disabled'),
      colorBorderSecondary: value('--color-border'),
      colorBgTextHover: `color-mix(in srgb, ${text} ${mode === 'dark' ? 12 : 6}%, transparent)`,
      borderRadius: pixels('--radius-control'),
      borderRadiusSM: pixels('--radius-control'),
      borderRadiusLG: pixels('--radius-surface'),
      paddingXS: pixels('--space-2'),
      boxShadow: 'none',
      boxShadowSecondary: 'var(--shadow-md)',
    };
  }, [mode, theme]);
};
