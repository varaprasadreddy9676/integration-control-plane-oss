const FOCUSABLE_FIELD_SELECTOR = [
  'input:not([disabled]):not([type="hidden"]):not([readonly])',
  'textarea:not([disabled]):not([readonly])',
  'select:not([disabled])',
  'button[role="combobox"]:not([disabled])',
  '[contenteditable="true"]',
].join(', ');

/**
 * Focus the first editable interactive control inside a tab panel.
 * Used when jumping to a configuration section via Edit/Configure links (#82 item 7).
 */
export function focusFirstFieldInPanel(panelId: string): void {
  const tryFocus = () => {
    const panel = document.getElementById(panelId);
    if (!panel) return;
    panel.scrollIntoView?.({ block: 'start' });
    const firstField = panel.querySelector<HTMLElement>(FOCUSABLE_FIELD_SELECTOR);
    if (firstField) {
      firstField.focus({ preventScroll: false });
      return;
    }
    panel.tabIndex = -1;
    panel.focus({ preventScroll: true });
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(tryFocus));
  } else {
    tryFocus();
  }
}
