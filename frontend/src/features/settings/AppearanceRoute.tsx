import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { resolveThemeTokens } from '@astryxdesign/core/theme/tokens';
import { Theme as AstryxTheme } from '@astryxdesign/core/theme';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PageTemplate } from '../../components/common/PageTemplate';
import { Panel } from '../../design-system/primitives';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useNotify } from '../../hooks/useNotify';
import { useAuth } from '../../app/auth-context';
import { useThemeMode } from '../../app/theme-provider';
import { useBranding } from '../../app/branding-provider';
import { DEFAULT_BRANDING, isLogoAddress } from '../../app/branding';
import {
  THEME_PACK_LIST,
  THEME_PACKS,
  type ThemePackId,
} from '../../design-system/theme/packs';
import { resolveThemeToken } from '../../design-system/theme/resolve-theme-token';
import './appearance.css';

type Mode = 'light' | 'dark';

const rgb = (hex: string) => {
  const h = hex.trim().replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
};

const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
  if (!a.startsWith('#') || !b.startsWith('#')) return 0;
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const colorsFor = (packId: ThemePackId, mode: Mode) => {
  const tokens = resolveThemeTokens(THEME_PACKS[packId].theme, { mode });
  const at = (name: string) => resolveThemeToken(tokens[name], mode) || '';
  return {
    paper: at('--color-background-body'),
    surface: at('--color-background-surface'),
    line: at('--color-border'),
    ink: at('--color-text-primary'),
    secondary: at('--color-text-secondary'),
    accent: at('--color-accent'),
    onAccent: at('--color-on-accent'),
    success: at('--color-success'),
    error: at('--color-error'),
  };
};

export const AppearanceRoute = () => {
  const { pack, setPack, mode, setMode } = useThemeMode();
  const { branding, updateBranding, isSaving } = useBranding();
  const { user } = useAuth();
  const canBrand = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const [confirmingReset, setConfirmingReset] = useState(false);
  const message = useNotify();
  const [draft, setDraft] = useState({
    productName: branding.productName,
    workspaceName: branding.workspaceName ?? '',
    logoUrl: branding.logoUrl ?? '',
  });

  useEffect(() => {
    setDraft({
      productName: branding.productName,
      workspaceName: branding.workspaceName ?? '',
      logoUrl: branding.logoUrl ?? '',
    });
  }, [branding]);

  const logoValid = isLogoAddress(draft.logoUrl);

  const save = async (next: { productName: string; workspaceName: string; logoUrl: string }, done: string) => {
    try {
      await updateBranding(next);
      message.success(done);
    } catch (error) {
      message.error(error instanceof Error && error.message ? `Branding was not changed: ${error.message}` : 'Branding was not changed. Try again.');
    }
  };
  const resetBranding = async () => {
    await save(
      { productName: DEFAULT_BRANDING.productName, workspaceName: DEFAULT_BRANDING.workspaceName ?? '', logoUrl: DEFAULT_BRANDING.logoUrl ?? '' },
      'Branding reset for all organizations'
    );
    setConfirmingReset(false);
  };

  const previews = useMemo(
    () =>
      THEME_PACK_LIST.map((entry) => {
        const c = colorsFor(entry.id, mode);
        const worstText = Math.min(contrast(c.ink, c.surface), contrast(c.secondary, c.surface));
        const accentRatio = contrast(c.accent, c.paper);
        return { entry, c, passes: worstText >= 4.5 && accentRatio >= 3 };
      }),
    [mode]
  );

  return (
    <PageTemplate
      title="Appearance"
      description="Your theme and mode apply to you, in this browser only."
      contentClassName="appearance-page"
    >
      <Panel
        title="Your theme"
        description="Each picture shows the theme in the mode you are using now."
      >

        <div className="appearance-grid" role="group" aria-label="Theme">
          {previews.map(({ entry, passes }) => (
            <div
              key={entry.id}
              role="button"
              aria-pressed={pack === entry.id}
              tabIndex={0}
              className="appearance-card"
              onClick={() => setPack(entry.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setPack(entry.id);
                }
              }}
            >
              <AstryxTheme theme={entry.theme} mode={mode}>
                <div className="appearance-preview">
                  <span className="appearance-mini">
                    <span className="appearance-mini-value">1,284</span>
                    <span className="appearance-mini-status">
                      <span className="appearance-dot" /> Delivered
                    </span>
                  </span>
                  <span className="appearance-swatches" aria-hidden="true">
                    <span className="sw-paper" />
                    <span className="sw-accent" />
                    <span className="sw-success" />
                    <span className="sw-error" />
                  </span>
                </div>
              </AstryxTheme>
              <span className="appearance-card-body">
                <span className="appearance-card-title">
                  {entry.name}
                  {pack === entry.id && <span className="appearance-current">Current</span>}
                  <span className={`appearance-aa ${passes ? 'is-pass' : 'is-fail'}`}>
                    {passes ? 'Easy to read' : 'Low contrast'}
                  </span>
                </span>
                <span className="appearance-card-desc">{entry.description}</span>
              </span>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Display mode">
        <div className="appearance-row">
          <Text as="div" display="block" className="console-type-body">
            Mode
          </Text>
          <div className="appearance-seg" role="group" aria-label="Mode">
            {(['light', 'dark'] as const).map((value) => (
              <Button
                key={value}
                label={value === 'light' ? 'Light' : 'Dark'}
                variant={mode === value ? 'primary' : 'secondary'}
                size="sm"
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              />
            ))}
          </div>
        </div>

      </Panel>

      {canBrand && (
        <Panel
          title="Branding for all organizations"
          description="The name and logo in the menu, on the sign-in page and in the browser tab. Everyone in every organization sees them."
        >
          <div className="appearance-field">
            <TextInput label="Product name" value={draft.productName} onChange={(value) => setDraft((current) => ({ ...current, productName: value }))} />
          </div>
          <div className="appearance-field">
            <TextInput label="Name above the product name" isOptional placeholder="For example your hospital group" value={draft.workspaceName} onChange={(value) => setDraft((current) => ({ ...current, workspaceName: value }))} />
          </div>
          <div className="appearance-field">
            <TextInput label="Logo address" isOptional status={logoValid ? undefined : { type: 'error', message: 'Enter a full address that starts with https://' }} placeholder="https://…" value={draft.logoUrl} onChange={(value) => setDraft((current) => ({ ...current, logoUrl: value }))} />
          </div>
          <div className="appearance-actions">
            <Button label="Save branding" variant="primary" size="sm" isDisabled={isSaving || !logoValid} onClick={() => void save(draft, 'Branding saved for all organizations')} />
            <Button label="Reset to original" variant="secondary" size="sm" isDisabled={isSaving} onClick={() => setConfirmingReset(true)} />
          </div>
        </Panel>
      )}

      <ConfirmDialog
        isOpen={confirmingReset}
        onClose={() => setConfirmingReset(false)}
        title="Reset branding for all organizations?"
        description={`Everyone will see "${DEFAULT_BRANDING.productName}" instead of "${branding.productName}". The name above it and the logo go back to the original too.`}
        actionLabel="Reset branding"
        destructive
        isBusy={isSaving}
        onConfirm={resetBranding}
      />
    </PageTemplate>
  );
};
