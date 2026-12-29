import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrandingProvider, useBranding } from '../app/branding-provider';
import { render } from '@testing-library/react';
import { resolveThemeTokens } from '@astryxdesign/core/theme/tokens';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useThemeMode } from '../app/theme-provider';
import { THEME_PACK_LIST } from '../design-system/theme/packs';
import { resolveThemeToken } from '../design-system/theme/resolve-theme-token';

vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: null }) }));
vi.mock('../utils/auth-storage', () => ({
  getAuthToken: () => 'test-token',
  getAuthUser: () => ({ role: 'SUPER_ADMIN' }),
  isAuthChange: () => false,
}));

function Preferences() {
  const { mode, pack } = useThemeMode();
  const { branding } = useBranding();
  return <span>{pack} {mode} {branding.productName} {branding.logoUrl}</span>;
}

describe('Studio preferences', () => {
  afterEach(() => localStorage.clear());

  it.each(['ledger', 'graphite', 'midnight', 'cobalt', 'contrast', 'studio', 'unknown', 'constructor'])(
    'migrates %s without changing mode or branding',
    (previous) => {
      localStorage.setItem('uiPack', previous);
      localStorage.setItem('themeMode', 'dark');
      localStorage.setItem('uiAccent', 'violet');
      localStorage.setItem('uiCorners', 'sharp');
      localStorage.setItem('density', 'small');
      const client = new QueryClient();
      client.setQueryData(['ui-branding', 'SUPER_ADMIN', null], {
        branding: { productName: 'Example studio', logoUrl: '/example-logo.svg' },
      });
      const expected = previous === 'contrast' ? 'contrast' : 'studio';
      const view = render(
        <ThemeProvider>
          <QueryClientProvider client={client}>
            <BrandingProvider><Preferences /></BrandingProvider>
          </QueryClientProvider>
        </ThemeProvider>
      );
      expect(view.getByText(`${expected} dark Example studio /example-logo.svg`)).toBeTruthy();
      expect(localStorage.getItem('uiPack')).toBe(expected);
      expect(localStorage.getItem('uiAccent')).toBeNull();
      expect(localStorage.getItem('uiCorners')).toBeNull();
      expect(localStorage.getItem('density')).toBeNull();
    }
  );
});

function luminance(hex: string) {
  expect(hex).toMatch(/^#[a-f\d]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('Studio contrast', () => {
  it.each(['light', 'dark'] as const)('checks text, actions, selection and control boundaries in %s mode', (mode) => {
    expect(THEME_PACK_LIST.map(({ id }) => id)).toEqual(['studio', 'contrast']);
    for (const { theme, id } of THEME_PACK_LIST) {
      const tokens = resolveThemeTokens(theme, { mode });
      const value = (name: string) => resolveThemeToken(tokens[`--color-${name}`] ?? theme.localTokens?.[`--color-${name}`], mode)!;
      const check = (ink: string, fill: string, minimum = 4.5) => {
        const a = luminance(value(ink));
        const b = luminance(value(fill));
        expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${id} ${ink} on ${fill}`).toBeGreaterThanOrEqual(minimum);
      };
      for (const fill of ['background-body', 'background-surface']) {
        for (const ink of ['text-primary', 'text-secondary', 'text-success', 'text-warning', 'text-error']) check(ink, fill);
        check('border-emphasized', fill, 3);
        check('focus-ring', fill, 3);
      }
      check('accent', 'background-body', 3);
      check('text-primary', 'background-muted');
      check('text-secondary', 'background-muted');
      check('on-accent', 'accent');
      check('text-accent', 'background-row-active');
      // Messages sit on an inverted surface: light ink on a light page's dark one, and the reverse.
      check(mode === 'light' ? 'on-dark' : 'on-light', 'background-inverted');
      // Astryx gives an error message whichever ink reads better, which is the light one in both modes.
      check('on-dark', 'background-error-inverted');
    }
  });
});
