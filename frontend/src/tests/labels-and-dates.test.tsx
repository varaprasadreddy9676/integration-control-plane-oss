import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RelativeTime } from '../components/common/RelativeTime';
import { formatDateTime, formatDateTimeInZone, formatDateTimeWithSeconds, formatRelative } from '../utils/format';
import { codeLabel, featureLabel, roleLabel } from '../utils/labels';

describe('names people read', () => {
  it('shows roles by name, custom roles as words, and a dash when there is none', () => {
    expect(roleLabel('ORG_ADMIN')).toBe('Organization admin');
    expect(roleLabel('SUPER_ADMIN')).toBe('Super admin');
    expect(roleLabel('SUPPORT_OPERATOR')).toBe('Support operator');
    expect(roleLabel(undefined)).toBe('—');
  });

  it('turns codes into sentence-case words and keeps acronyms', () => {
    expect(codeLabel('RATE_LIMITS_EXPORT')).toBe('Rate limits export');
    expect(codeLabel('integration.updated')).toBe('Integration updated');
    expect(codeLabel('api_keys')).toBe('API keys');
    expect(featureLabel('dlq')).toBe('Dead letters');
  });
});

describe('dates people read', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('uses one format, and a dash for a missing or invalid date', () => {
    expect(formatDateTimeInZone('2026-12-26T03:07:00Z', 'Asia/Kolkata')).toBe('Dec 26, 2026 08:37');
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime('not a date')).toBe('—');
    expect(formatRelative(null)).toBe('—');
  });

  it('shows the age with the exact time as a tooltip', () => {
    const value = '2026-12-26T09:00:00Z';
    render(<RelativeTime value={value} />);
    expect(screen.getByText('3 hours ago')).toHaveAttribute('title', formatDateTimeWithSeconds(value));
  });
});
