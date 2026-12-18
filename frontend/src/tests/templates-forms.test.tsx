import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ getTemplateById: vi.fn(), createTemplate: vi.fn(), updateTemplate: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../features/integrations/components/MonacoEditorInput', () => ({ MonacoEditorInput: () => <div>Script editor</div> }));

import { firstTemplateProblem } from '../features/templates/routes/TemplatesRoute';
import { parseJsonField, validateTemplateForm } from '../features/templates/routes/TemplateDetailRoute';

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
    const blank = { name: '', description: '', category: '', eventType: [], targetUrl: '', httpMethod: 'POST', authType: 'API_KEY', timeoutMs: 10000, retryCount: 3, isActive: true };
    expect(Object.keys(validateTemplateForm(blank)).sort()).toEqual(['category', 'description', 'eventType', 'name', 'targetUrl']);
    expect(validateTemplateForm({ ...blank, name: 'n', description: 'd', category: 'EHR', eventType: ['A'], targetUrl: 'nope' }).targetUrl).toBe('Must be a valid URL');
    expect(parseJsonField('{"a":1}', 'Headers')).toEqual({ value: { a: 1 } });
    expect(parseJsonField('{', 'Headers')).toEqual({ error: 'Invalid JSON in Headers field' });
  });
});

describe('template editor', () => {
  beforeEach(() => vi.clearAllMocks());

  async function renderNew() {
    const { TemplateDetailRoute } = await import('../features/templates/routes/TemplateDetailRoute');
    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/templates/new']}>
            <Routes><Route path="/templates/new" element={<TemplateDetailRoute />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
  }

  it('shows what is missing and does not save an empty template', async () => {
    await renderNew();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Create template' }))[0]);
    expect(await screen.findByText('Template name is required')).toBeInTheDocument();
    expect(screen.getByText('Target URL is required')).toBeInTheDocument();
    expect(api.createTemplate).not.toHaveBeenCalled();
  });

  it('keeps asking for the category and event types', async () => {
    api.createTemplate.mockResolvedValue({});
    await renderNew();
    fireEvent.change(await screen.findByLabelText(/^Template name/), { target: { value: 'Epic' } });
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Syncs visits' } });
    fireEvent.change(screen.getByLabelText(/^Target URL/), { target: { value: 'https://api.example.test/x' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Create template' })[0]);
    // Category and event types are still missing, so nothing is sent.
    expect(await screen.findByText('Category is required')).toBeInTheDocument();
    await waitFor(() => expect(api.createTemplate).not.toHaveBeenCalled());
  });
});
