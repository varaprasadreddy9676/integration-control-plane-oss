import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import QuickstartSection from '../features/landing/sections/QuickstartSection';
import { copyTextToClipboard } from '../utils/clipboard';

vi.mock('../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }));

describe('landing quickstart', () => {
  it('offers laptop and VPS tabs, copyable commands, and the three first-run steps', async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValue(true);
    render(<QuickstartSection />);

    expect(screen.getByRole('tab', { name: 'Laptop' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('docker compose up -d')).toBeInTheDocument();
    expect(screen.getByText(/Open setup/)).toBeInTheDocument();
    expect(screen.getByText('Sample event result: SUCCESS')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy laptop command' }));
    expect(copyTextToClipboard).toHaveBeenCalledWith('docker compose up -d');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy laptop command' })).toHaveTextContent('Copied'));

    fireEvent.click(screen.getByRole('tab', { name: 'VPS' }));
    expect(screen.getByText(/raw\.githubusercontent\.com.*install\.sh \| sudo bash/)).toBeInTheDocument();
    expect(screen.getByText(/HTTPS address printed by the installer/)).toBeInTheDocument();
  });
});
