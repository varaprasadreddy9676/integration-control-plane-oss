import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExamplesRoute } from '../features/examples/ExamplesRoute';
import { getGalleryExamples, installGalleryExample, runGalleryExample } from '../services/api';

vi.mock('../services/api', () => ({
  getGalleryExamples: vi.fn(),
  installGalleryExample: vi.fn(),
  runGalleryExample: vi.fn(),
}));

vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => ({ role: 'ORG_ADMIN' }) }));

const sample = {
  id: 'simple-webhook', order: 1, title: 'Simple webhook', goal: 'Send an event to a webhook.',
  audience: 'New users', tags: ['outbound', 'starter'],
  sampleEvent: { event_type: 'gallery.simple', payload: { orderId: 'ord-1' } },
  integration: { httpMethod: 'POST', endpoint: 'echo' },
  expectedOutcome: 'The echo target returns HTTP 200.', whatToLookAt: ['Request body', 'Delivery trace steps'],
};

describe('ExamplesRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    vi.mocked(getGalleryExamples).mockResolvedValue({ examples: [sample] });
    vi.mocked(installGalleryExample).mockResolvedValue({ integration: { id: 'int-1', name: 'Example: Simple webhook', eventType: 'gallery.simple', direction: 'OUTBOUND', isActive: true }, existing: false });
    vi.mocked(runGalleryExample).mockResolvedValue({ logId: 'log-1', status: 'SUCCESS', traceUrl: '/logs/log-1' });
  });

  it('shows examples, opens details and exposes sample payload and hints', async () => {
    render(<MemoryRouter><ExamplesRoute /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Simple webhook' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(await screen.findByText('Sample event')).toBeInTheDocument();
    expect(screen.getByText(/ord-1/)).toBeInTheDocument();
    expect(screen.getByText('What to look at')).toBeInTheDocument();
  });

  it('adds an example, runs its sample and links to the delivery trace', async () => {
    render(<MemoryRouter><ExamplesRoute /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'Simple webhook' });
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run with sample data' }));
    await waitFor(() => expect(runGalleryExample).toHaveBeenCalledWith('simple-webhook', 'int-1', undefined));
    expect(installGalleryExample).toHaveBeenCalledWith('simple-webhook');
    expect(await screen.findByRole('link', { name: 'View delivery trace' })).toHaveAttribute('href', '/logs/log-1');
  });
});
