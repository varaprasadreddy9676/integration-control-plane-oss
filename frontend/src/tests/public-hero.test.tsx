import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicHero from '../features/landing/sections/PublicHero';

describe('Public landing hero', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows the recovered delivery immediately and lets visitors inspect both outcomes', () => {
    render(<PublicHero />);
    const detail = screen.getByRole('complementary', { name: 'Step details' });
    expect(screen.getByRole('status', { name: 'Sample delivery status' })).toHaveTextContent('Delivered after 3 attempts');
    expect(within(detail).getByText(/scheduled a retry/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Attempt 3/ }));
    expect(within(detail).getByText(/destination accepted the delivery/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Self-host ICPlane' })).toHaveAttribute('href', '#quickstart');
  });

  it('replays only on demand and reveals the failed and successful attempts in order', async () => {
    vi.useFakeTimers();
    render(<PublicHero />);
    fireEvent.click(screen.getByRole('button', { name: 'Replay sample delivery' }));
    const status = screen.getByRole('status', { name: 'Sample delivery status' });
    expect(status).toHaveTextContent('Replaying delivery');
    expect(screen.getByRole('button', { name: /Attempt 3/ })).toBeDisabled();

    for (const delay of [420, 540, 710]) await act(() => vi.advanceTimersByTimeAsync(delay));
    expect(screen.getByRole('button', { name: /Attempt 2.*503/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Attempt 3/ })).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(760));
    expect(screen.getByRole('button', { name: /Attempt 3.*200/ })).toBeEnabled();
    expect(status).toHaveTextContent('Delivered after 3 attempts');
  });

  it('reveals the whole trace without waiting when reduced motion is preferred', () => {
    const original = window.matchMedia('(prefers-reduced-motion: reduce)');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ ...original, matches: true });
    render(<PublicHero />);
    fireEvent.click(screen.getByRole('button', { name: 'Replay sample delivery' }));
    expect(screen.getByRole('status', { name: 'Sample delivery status' })).toHaveTextContent('Delivered after 3 attempts');
    expect(screen.getByRole('button', { name: /Attempt 3.*200/ })).toBeEnabled();
  });
});
