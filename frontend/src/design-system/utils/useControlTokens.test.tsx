import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { integrationConsoleTheme } from '../theme/integration-console';
import { useControlTokens } from './useControlTokens';

const appTheme = vi.hoisted(() => ({ mode: 'light' }));
vi.mock('../../app/theme-provider', () => ({
  useThemeMode: () => ({ mode: appTheme.mode, theme: integrationConsoleTheme }),
}));

afterEach(() => {
  appTheme.mode = 'light';
});

describe('useControlTokens', () => {
  it.each(['light', 'dark'])('serves plain hex colours and pixel numbers in %s mode', (mode) => {
    appTheme.mode = mode;
    const { current: token } = renderHook(() => useControlTokens()).result;
    for (const colour of [token.colorText, token.colorTextBase, token.colorTextSecondary, token.colorTextDisabled, token.colorBorderSecondary]) {
      expect(colour).toMatch(/^#[\da-f]{3,8}$/i);
    }
    for (const size of [token.borderRadius, token.borderRadiusSM, token.borderRadiusLG, token.paddingXS]) {
      expect(size).toBeGreaterThan(0);
    }
  });

  it('follows the mode', () => {
    const light = renderHook(() => useControlTokens()).result.current.colorText;
    appTheme.mode = 'dark';
    expect(renderHook(() => useControlTokens()).result.current.colorText).not.toBe(light);
  });
});
