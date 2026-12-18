import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkImportModal, parseEventsJson } from '../features/events/components/BulkImportModal';

vi.mock('../services/api', () => ({
  bulkImportEvents: vi.fn(),
  bulkImportEventsJSON: vi.fn(),
  downloadImportTemplate: vi.fn(),
}));

describe('BulkImportModal tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  });

  it('switches input panels accessibly and keeps the file panel mounted', async () => {
    render(<BulkImportModal open onClose={vi.fn()} onSuccess={vi.fn()} />);

    const fileTab = await screen.findByRole('tab', { name: 'File Upload' });
    const jsonTab = screen.getByRole('tab', { name: 'JSON Input' });
    const filePanel = document.getElementById('file-upload-panel');
    const jsonPanel = document.getElementById('json-input-panel');
    expect(filePanel).not.toBeNull();
    expect(jsonPanel).not.toBeNull();

    expect(fileTab).toHaveAttribute('aria-selected', 'true');
    expect(filePanel).toBeVisible();
    expect(jsonPanel).not.toBeVisible();

    fireEvent.click(jsonTab);

    expect(jsonTab).toHaveAttribute('aria-selected', 'true');
    expect(jsonPanel).toBeVisible();
    expect(filePanel).not.toBeVisible();
    expect(screen.getByPlaceholderText(/Paste JSON array or object with events array/)).toBeVisible();

    fireEvent.click(fileTab);
    expect(filePanel).toBeVisible();
    expect(jsonPanel).not.toBeVisible();
  });

  it('names the problem when pasted JSON cannot be imported', () => {
    expect(parseEventsJson('{').error).toMatch(/^Invalid JSON/);
    expect(parseEventsJson('{"a":1}').error).toBe('JSON must contain an "events" array or be an array');
    expect(parseEventsJson('[{"eventType":"A"}]').events).toHaveLength(1);
    expect(parseEventsJson('{"events":[{}]}').events).toHaveLength(1);
  });

  it('shows the first ten row errors and counts the rest', async () => {
    const { bulkImportEventsJSON } = await import('../services/api');
    const failed = Array.from({ length: 12 }, (_, index) => ({ index, eventType: 'A', error: 'bad', code: 'X' }));
    vi.mocked(bulkImportEventsJSON).mockResolvedValue({ success: false, summary: { total: 12, successful: 0, failed: 12, duplicates: 0 }, results: { successful: [], failed, duplicates: [] } } as any);
    render(<BulkImportModal open onClose={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'JSON Input' }));
    fireEvent.change(screen.getByPlaceholderText(/Paste JSON array/), { target: { value: '[{"eventType":"A"}]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Validate only' }));
    expect(await screen.findByText('12 validation failures')).toBeInTheDocument();
    expect(screen.getByText('Event 10 (A): bad')).toBeInTheDocument();
    expect(screen.queryByText('Event 11 (A): bad')).toBeNull();
    expect(screen.getByText('… and 2 more validation errors')).toBeInTheDocument();
  });
});
