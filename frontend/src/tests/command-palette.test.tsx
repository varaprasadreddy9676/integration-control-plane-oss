import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { CommandPalette } from '../components/layout/CommandPalette';
import tracker from '../services/activity-tracker';

const org = 900001;
const navigate = vi.fn();
const close = vi.fn();
const request = vi.fn();
const groups = [{ label: 'Workspace', items: [{ key: '/logs', label: 'Delivery history', icon: null }] }];
const palette = (orgId = org) => (
  <ThemeProvider>
    <CommandPalette open orgId={orgId} navGroups={groups} onNavigate={navigate} onClose={close} />
  </ThemeProvider>
);
const records = [
  { kind: 'event', id: 'evt&a', title: 'Received', subtitle: 'Accepted', link: '/events?eventId=evt%26a' },
  { kind: 'delivery', id: 'sample', title: 'Attempt', subtitle: 'Failed', link: '/logs/sample' },
  { kind: 'integration', id: 'sync', title: 'Sync [masked]', subtitle: 'Outbound', link: '/integrations/sync' },
  { kind: 'job', id: 'daily', title: 'Daily run', subtitle: 'Scheduled job', link: '/scheduled-jobs/daily' },
];
function reply(data = {}) {
  return new Response(JSON.stringify({ orgId: org, results: records, ...data }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
function type(value: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
}
async function tick(ms = 400) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    request.mockReset().mockImplementation(async () => reply())
  );
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('debounces scoped body-only searches without polling or tracking the term', async () => {
  const activity = vi.spyOn(tracker, 'track');
  render(palette());
  type('x');
  await tick();
  type('xy');
  await tick(100);
  type('xyz-private');
  expect(request).not.toHaveBeenCalled();
  await tick();
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url).toMatch(/\/search\?orgId=900001$/);
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({ q: 'xyz-private' });
  await tick(60000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(activity).not.toHaveBeenCalled();
  expect(JSON.stringify([location.href, history.state, localStorage])).not.toContain('xyz-private');
});

it('groups masked records after pages and opens the scoped event filter by keyboard without saving records', async () => {
  const save = vi.spyOn(Storage.prototype, 'setItem');
  render(palette());
  type('delivery');
  await tick();
  expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
    'Pages',
    'Integrations',
    'Jobs',
    'Deliveries',
    'Events',
  ]);
  expect(screen.getByText('Sync [masked]')).toBeVisible();
  const input = screen.getByRole('textbox');
  expect(input).toHaveFocus();
  for (let i = 0; i < 4; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Received');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(navigate).toHaveBeenCalledWith('/events?orgId=900001&eventId=evt%26a');
  expect(close).toHaveBeenCalled();
  expect(save.mock.calls.filter(([key]) => key === 'cmd-palette-recent')).toEqual([]);
});

it('shows the identifier restriction without echoing the value or exposing links or export actions', async () => {
  const message = 'Addresses and phone numbers cannot be searched here.';
  request.mockResolvedValueOnce(reply({ results: [], restricted: { reason: 'IDENTIFIER_NOT_SEARCHABLE', message } }));
  render(palette());
  type('0000000000');
  await tick();
  expect(screen.getByText(message)).toBeVisible();
  expect(document.body.textContent).not.toContain('0000000000');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: /copy|export/i })).toBeNull();
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(navigate).not.toHaveBeenCalled();
});

it('clears records and ignores old and mismatched responses across organizations', async () => {
  const view = render(palette());
  type('first');
  await tick();
  expect(screen.getByText('Daily run')).toBeVisible();
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  type('next');
  expect(screen.queryByText('Daily run')).toBeNull();
  await tick();
  view.rerender(palette(org + 1));
  expect(screen.getByRole('textbox')).toHaveValue('');
  type('second');
  await tick();
  finish(reply());
  await tick();
  expect(request).toHaveBeenCalledTimes(3);
  expect(screen.queryByText('Daily run')).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
});

it('keeps pages usable after a failed lookup and cancels pending work on close', async () => {
  request.mockRejectedValueOnce(new Error('private failure'));
  const view = render(palette());
  type('delivery');
  await tick();
  expect(screen.getByText('Record search is unavailable.')).toBeVisible();
  expect(screen.getByText('Delivery history')).toBeVisible();
  type('another');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(close).toHaveBeenCalled();
  view.unmount();
  await tick();
  expect(request).toHaveBeenCalledTimes(1);
});

it('explains rate limits without retrying or displaying the server error', async () => {
  request.mockResolvedValueOnce(new Response('private failure', { status: 429 }));
  render(palette());
  type('sample');
  await tick(60000);
  expect(screen.getByText('Wait a moment before searching again.')).toBeVisible();
  expect(document.body.textContent).not.toContain('private failure');
  expect(request).toHaveBeenCalledTimes(1);
});

it('opens only the permitted job with the current scope and no search text', async () => {
  request.mockResolvedValueOnce(reply({ results: [records[3]] }));
  render(palette());
  type('sample');
  await tick();
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.click(screen.getByText('Daily run'));
  expect(navigate).toHaveBeenCalledWith('/scheduled-jobs/daily?orgId=900001');
});

it('keeps delivery filters while dropping free text from the destination', async () => {
  const original = location.href;
  try {
    history.replaceState(null, '', '?status=FAILED&search=private');
    render(palette());
    type('sample');
    await tick();
    fireEvent.click(screen.getByText('Attempt'));
    expect(navigate).toHaveBeenCalledWith('/logs/sample?orgId=900001&status=FAILED');
  } finally {
    history.replaceState(null, '', original);
  }
});

it('routes inbound integrations to their scoped detail page', async () => {
  request.mockResolvedValueOnce(reply({ results: [{ ...records[2], subtitle: 'Inbound · inactive' }] }));
  render(palette());
  type('sample');
  await tick();
  fireEvent.click(screen.getByText('Sync [masked]'));
  expect(navigate).toHaveBeenCalledWith('/inbound-integrations/sync?orgId=900001');
});
