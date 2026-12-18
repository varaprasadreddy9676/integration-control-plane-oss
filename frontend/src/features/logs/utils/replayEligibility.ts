/**
 * The server's one answer to "may this delivery be sent again?" (issue #18), and how a screen
 * words and acts on it. The screen never decides: it shows the verdict, collects what the
 * verdict requires, and the server checks again when the action runs.
 */

export type ReplayVerdictName = 'safe' | 'check_first' | 'blocked';
export type ReplayRequirement = 'partner_check' | 'confirm_changed_target';

export interface ReplaySide {
  target: string | null;
  revision: string | null;
  destination?: { id: string | null; name: string | null };
}

export interface ReplayEligibility {
  eligible: boolean;
  verdict: ReplayVerdictName;
  reasons: string[];
  reasonCodes?: string[];
  requires: ReplayRequirement[];
  original: ReplaySide | null;
  current: ReplaySide | null;
}

export const verdictTitle = (verdict: ReplayVerdictName): string =>
  verdict === 'safe' ? 'Safe to send again' : verdict === 'check_first' ? 'Check first' : 'Cannot be sent again';

export const showsChange = (eligibility: ReplayEligibility): boolean =>
  Boolean(eligibility.requires.includes('confirm_changed_target') && eligibility.original && eligibility.current);

/** Why the send button is off, or null when it may be pressed. */
export const sendBlockedBecause = (
  eligibility: ReplayEligibility | undefined,
  { confirmedChangedTarget }: { confirmedChangedTarget: boolean }
): string | null => {
  if (!eligibility) return 'Checking whether this can be sent again';
  if (eligibility.verdict === 'blocked') return eligibility.reasons[0] || 'This cannot be sent again';
  if (eligibility.requires.includes('partner_check')) return 'Check partner status first';
  if (eligibility.requires.includes('confirm_changed_target') && !confirmedChangedTarget) {
    return 'Confirm the changed destination to continue';
  }
  return null;
};
