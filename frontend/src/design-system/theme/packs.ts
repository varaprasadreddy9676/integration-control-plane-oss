import { highContrast } from '../../../themes/studio/palette';
import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral';
import { integrationTheme, studioOptions } from './integration-theme';

export const THEME_PACKS = {
  studio: {
    id: 'studio',
    name: 'Studio',
    description: 'Neutral surfaces with cobalt actions.',
    theme: integrationTheme,
  },
  contrast: {
    id: 'contrast',
    name: 'High contrast',
    description: 'Stronger outlines and higher text contrast.',
    theme: defineTheme({ name: 'contrast', extends: neutralTheme, ...studioOptions(highContrast, 'high') }),
  },
} as const;

export type ThemePackId = keyof typeof THEME_PACKS;
export const THEME_PACK_LIST = Object.values(THEME_PACKS);
export const DEFAULT_PACK: ThemePackId = 'studio';

export const isThemePackId = (value: unknown): value is ThemePackId =>
  value === 'studio' || value === 'contrast';
