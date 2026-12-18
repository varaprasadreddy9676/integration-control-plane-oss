import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import type { EventType } from '../services/api';
import { EventDetailDrawer } from '../features/events/components/EventDetailDrawer';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
});

describe('EventDetailDrawer tabs', () => {
  it('associates each tab with its panel and switches the visible content', async () => {
    const event: EventType = {
      eventType: 'VISIT_CREATED',
      orgId: null,
      label: 'Visit Created',
      description: 'A visit was created',
      category: 'Visits',
      implementationClass: 'VisitCreatedEvent',
      fields: [{ name: 'visitId', path: 'visitId', type: 'string', required: true, description: 'Visit id' }],
      samplePayload: { visitId: 'visit-123' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const onClose = vi.fn();
    const onCreateIntegration = vi.fn();
    const { rerender } = render(
      <ThemeProvider><EventDetailDrawer open onClose={onClose} onCreateIntegration={onCreateIntegration} event={event} /></ThemeProvider>
    );

    expect(screen.getByText('VISIT_CREATED')).toBeInTheDocument();
    expect(screen.getByText('Visits')).toBeInTheDocument();

    const schemaTab = screen.getByRole('tab', { name: 'Field Schema (1)' });
    const sampleTab = screen.getByRole('tab', { name: 'Sample Payload' });
    const schemaPanel = document.getElementById('event-detail-schema-panel');
    const samplePanel = document.getElementById('event-detail-sample-panel');

    expect(schemaTab).toHaveAttribute('aria-selected', 'true');
    expect(schemaTab).toHaveAttribute('aria-controls', 'event-detail-schema-panel');
    expect(schemaPanel).toBeVisible();
    expect(samplePanel).not.toBeVisible();

    fireEvent.click(sampleTab);

    expect(sampleTab).toHaveAttribute('aria-selected', 'true');
    expect(sampleTab).toHaveAttribute('aria-controls', 'event-detail-sample-panel');
    expect(samplePanel).toBeVisible();
    expect(samplePanel).toHaveTextContent('visit-123');
    expect(schemaPanel).not.toBeVisible();

    rerender(
      <ThemeProvider><EventDetailDrawer open={false} onClose={onClose} onCreateIntegration={onCreateIntegration} event={event} /></ThemeProvider>
    );
    rerender(
      <ThemeProvider>
        <EventDetailDrawer
          open
          onClose={onClose}
          onCreateIntegration={onCreateIntegration}
          event={{ ...event, eventType: 'VISIT_UPDATED' }}
        />
      </ThemeProvider>
    );
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Field Schema (1)' })).toHaveAttribute('aria-selected', 'true')
    );
  });
});
