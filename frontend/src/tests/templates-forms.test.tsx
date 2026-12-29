import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getTemplateById: vi.fn(),
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  getEventTypes: vi.fn().mockResolvedValue(['PATIENT_CREATED', 'APPOINTMENT_CREATED']),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../features/integrations/components/MonacoEditorInput', () => ({ MonacoEditorInput: () => <div>Script editor</div> }));
vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => ({ role: 'ORG_ADMIN' }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 1 }) }));

import { firstTemplateProblem } from '../features/templates/routes/TemplatesRoute';
import {
  normalizeTemplateAuthType,
  normalizeTemplateEventType,
  parseJsonField,
  validateTemplateForm,
} from '../features/templates/routes/TemplateDetailRoute';

const template = { id: 't1', name: 'Slack', description: 'd', category: 'OTHER', metadata: { placeholders: { CHANNEL: 'Channel', BODY_PARAMS: 'Params' } } } as any;

describe('template rules', () => {
  it('names the first thing to fix before using a template', () => {
    expect(firstTemplateProblem(template, { name: ' ' }, {}, [])).toBe('Please provide a integration name.');
    expect(firstTemplateProblem(template, { name: 'A' }, {}, [])).toBe('Please add at least one body parameter');
    expect(firstTemplateProblem(template, { name: 'A' }, {}, [{ field: '', default: '' }])).toBe('All body parameters must have a field name');
    expect(firstTemplateProblem(template, { name: 'A' }, {}, [{ field: 'x', default: '' }])).toBe('Please fill in all required placeholders: CHANNEL');
    const ready = { name: 'A', targetUrl: 'ftp://x', timeoutMs: 30000, retryCount: 3 };
    expect(firstTemplateProblem(template, ready, { CHANNEL: 'c' }, [{ field: 'x', default: '' }])).toBe('Enter a valid HTTP/HTTPS target URL.');
    expect(firstTemplateProblem(template, { ...ready, targetUrl: 'https://x.example.test', timeoutMs: 100 }, { CHANNEL: 'c' }, [{ field: 'x', default: '' }])).toBe('Timeout must be between 500 and 60000 ms.');
    expect(firstTemplateProblem(template, { ...ready, targetUrl: 'https://x.example.test' }, { CHANNEL: 'c' }, [{ field: 'x', default: '' }])).toBeNull();
  });

  it('validates the template form and its JSON fields', () => {
    const blank = { name: '', description: '', category: '', eventType: '', targetUrl: '', httpMethod: 'POST', authType: 'API_KEY', timeoutMs: 10000, retryCount: 3, isActive: true };
    expect(Object.keys(validateTemplateForm(blank)).sort()).toEqual(['category', 'description', 'eventType', 'name', 'targetUrl']);
    expect(validateTemplateForm({ ...blank, name: 'n', description: 'd', category: 'EHR', eventType: 'A', targetUrl: 'nope' }).targetUrl).toBe('Must be a valid URL');
    expect(parseJsonField('{"a":1}', 'Headers')).toEqual({ value: { a: 1 } });
    expect(parseJsonField('{', 'Headers')).toEqual({ error: 'Invalid JSON in Headers field' });
  });

  it('normalizes legacy template auth types and event lists', () => {
    expect(normalizeTemplateAuthType('BEARER_TOKEN')).toBe('BEARER');
    expect(normalizeTemplateAuthType('BASIC_AUTH')).toBe('BASIC');
    expect(normalizeTemplateAuthType('OAUTH')).toBe('OAUTH2');
    expect(normalizeTemplateAuthType('API_KEY')).toBe('API_KEY');
    expect(normalizeTemplateEventType(['PATIENT_CREATED', 'OTHER'])).toBe('PATIENT_CREATED');
    expect(normalizeTemplateEventType('APPOINTMENT_CREATED')).toBe('APPOINTMENT_CREATED');
    expect(normalizeTemplateEventType([])).toBe('');
  });
});

describe('template editor', () => {
  beforeEach(() => vi.clearAllMocks());

  async function renderPath(path: string) {
    const { TemplateDetailRoute } = await import('../features/templates/routes/TemplateDetailRoute');
    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={[path]}>
            <Routes><Route path="/templates/:id" element={<TemplateDetailRoute />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
  }

  it('shows what is missing and does not save an empty template', async () => {
    await renderPath('/templates/new');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Create template' }))[0]);
    expect(await screen.findByText('Template name is required')).toBeInTheDocument();
    expect(screen.getByText('Target URL is required')).toBeInTheDocument();
    expect(api.createTemplate).not.toHaveBeenCalled();
  });

  it('keeps asking for the category and event type', async () => {
    api.createTemplate.mockResolvedValue({});
    await renderPath('/templates/new');
    fireEvent.change(await screen.findByLabelText(/^Template name/), { target: { value: 'Epic' } });
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Syncs visits' } });
    fireEvent.change(screen.getByLabelText(/^Target URL/), { target: { value: 'https://api.example.test/x' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Create template' })[0]);
    // Category and event type are still missing, so nothing is sent.
    expect(await screen.findByText('Category is required')).toBeInTheDocument();
    expect(screen.getByText('Choose an event')).toBeInTheDocument();
    await waitFor(() => expect(api.createTemplate).not.toHaveBeenCalled());
  });

  it('keeps 0 retries and does not save a sample script unasked', async () => {
    api.getTemplateById.mockResolvedValue({
      id: 'tpl-1',
      name: 'Zero retry',
      description: 'No retries',
      category: 'EHR',
      eventType: ['PATIENT_CREATED'],
      targetUrl: 'https://api.example.test/hook',
      httpMethod: 'POST',
      authType: 'BASIC_AUTH',
      timeoutMs: 5000,
      retryCount: 0,
      isActive: true,
    });
    api.updateTemplate.mockResolvedValue({});
    await renderPath('/templates/tpl-1');
    expect(await screen.findByDisplayValue('Zero retry')).toBeInTheDocument();
    expect(screen.getByLabelText(/Retries after a failure/)).toHaveValue('0');
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    await waitFor(() => expect(api.updateTemplate).toHaveBeenCalledTimes(1));
    expect(api.updateTemplate.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        eventType: 'PATIENT_CREATED',
        authType: 'BASIC',
        retryCount: 0,
        transformationMode: 'NONE',
        transformation: { mode: 'NONE', script: '' },
      })
    );
  });

  it('shows an error state with Try again when a template fails to load', async () => {
    api.getTemplateById.mockRejectedValueOnce(new Error('Network error'));
    await renderPath('/templates/tpl-missing');
    expect(await screen.findByText('Could not load this template')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
