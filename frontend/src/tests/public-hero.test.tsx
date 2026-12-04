import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicHero from '../features/landing/sections/PublicHero';
import PublicLanding from '../features/landing/sections/PublicLanding';
import { copyTextToClipboard } from '../utils/clipboard';

vi.mock('../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }));
const login = vi.fn();
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ login }) }));

const renderPublicLanding = () => render(<MemoryRouter><PublicLanding /></MemoryRouter>);

describe('Public landing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the approved hero promise, login CTA, and install command copy control', async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValue(true);
    render(<MemoryRouter><PublicHero /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Every delivery, accounted for.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Try the live demo/ })).toHaveAttribute('href', '/login');
    expect(screen.getByText(/curl -fsSL https:\/\/raw\.githubusercontent\.com\/varaprasadreddy9676\/integration-control-plane-oss\/main\/install\.sh \| sudo bash/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Copy VPS install command' }));
    expect(await screen.findByRole('button', { name: 'Copy VPS install command' })).toHaveTextContent('Copied');
  });

  it('replays the failed then retried delivery and updates its live status', async () => {
    vi.useFakeTimers();
    render(<MemoryRouter><PublicHero /></MemoryRouter>);
    const status = screen.getByRole('status');
    for (const delay of [400, 520, 680, 740, 760]) await act(() => vi.advanceTimersByTimeAsync(delay));
    expect(status).toHaveTextContent('Delivered after 3 attempts');
    fireEvent.click(screen.getByRole('button', { name: 'Break the destination and replay trace' }));
    expect(status).toHaveTextContent('Replaying delivery, step 1 of 5');
    for (const delay of [400, 520, 680, 740, 760]) await act(() => vi.advanceTimersByTimeAsync(delay));
    expect(status).toHaveTextContent('Delivered after 3 attempts');
    expect(screen.getByText('Attempt 1').closest('li')).toHaveTextContent('503');
    expect(screen.getByText('Attempt 2').closest('li')).toHaveTextContent('503');
    expect(screen.getByText('Attempt 3').closest('li')).toHaveTextContent('200');
  });

  it('shows the final trace immediately when reduced motion is preferred', () => {
    const original = window.matchMedia('(prefers-reduced-motion: reduce)');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ ...original, matches: true });
    render(<MemoryRouter><PublicHero /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Break the destination and replay trace' }));
    expect(screen.getByRole('status')).toHaveTextContent('Delivered after 3 attempts');
    expect(screen.getByText('Attempt 3').closest('li')).toHaveTextContent('200');
  });

  it('keeps prohibited claims out of the full landing and links security mapping to Trust', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false })));
    const { container } = renderPublicLanding();
    const copy = container.textContent?.toLowerCase() ?? '';
    expect(copy).not.toMatch(/certified|compliant|not promised/);
    expect(screen.getByRole('link', { name: /See what’s done and what isn’t/ })).toHaveAttribute('href', expect.stringContaining('/docs/compliance/TRUST.md'));
    expect(within(container).getByRole('heading', { name: 'Security built in.' })).toBeInTheDocument();
  });

  it('opens sign-in as a popup from the demo button instead of leaving the page', async () => {
    login.mockRejectedValueOnce(new Error('Invalid email or password'));
    renderPublicLanding();
    fireEvent.click(screen.getByRole('link', { name: /Try the live demo/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sign in' });
    expect(within(dialog).getByLabelText('Email')).toHaveFocus();
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'x' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(login).toHaveBeenCalledWith('a@b.co', 'x');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the same popup from the nav Sign in link', () => {
    renderPublicLanding();
    fireEvent.click(screen.getAllByRole('link', { name: 'Sign in' })[0]);
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeInTheDocument();
  });
});
