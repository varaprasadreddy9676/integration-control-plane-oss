import { Form } from '../components/common/form';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { spacing } from '../design-system/tokens/spacing';
import { IntegrationPageHeader } from '../features/integrations/routes/integrationDetail/components/IntegrationPageHeader';

describe('IntegrationPageHeader mobile actions', () => {
  it('keeps primary actions visible and groups secondary actions behind a named menu', () => {
    const { container } = render(
      <ThemeProvider>
        <MemoryRouter>
          <Form>
            <IntegrationPageHeader
              isCreate={false}
              isEditMode={false}
              isMultiAction={false}
              isActiveValue
              canEdit
              canExecute
              canExport
              isSaving={false}
              spacing={spacing}
              colors={{ success: { 600: 'var(--color-success-600)' }, warning: { 600: 'var(--color-warning-600)' } } as any}
              onSave={vi.fn()}
              onTest={vi.fn()}
              onTestWithoutSending={vi.fn()}
              onCancelEdit={vi.fn()}
              onEnterEditMode={vi.fn()}
              onDuplicate={vi.fn()}
              onExport={vi.fn()}
              onImport={vi.fn()}
              historyButton={<button type="button">History</button>}
            />
          </Form>
        </MemoryRouter>
      </ThemeProvider>
    );

    const actions = within(container).getByRole('region', { name: 'Integration actions' });
    for (const name of ['History', 'Test without sending', 'Edit', 'More integration actions']) {
      expect(within(actions).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(actions).queryByRole('button', { name: 'Duplicate' })).not.toBeInTheDocument();
  });

  it('hides actions the user cannot run', () => {
    const { container } = render(
      <ThemeProvider>
        <MemoryRouter>
          <Form>
            <IntegrationPageHeader
              isCreate={false} isEditMode={false} isMultiAction={false} isSaving={false}
              spacing={spacing} colors={{} as any} onSave={vi.fn()} onTest={vi.fn()}
              onCancelEdit={vi.fn()} onEnterEditMode={vi.fn()} onDuplicate={vi.fn()}
              onExport={vi.fn()} onImport={vi.fn()} canEdit={false} canExecute={false} canExport={false}
            />
          </Form>
        </MemoryRouter>
      </ThemeProvider>
    );
    const actions = within(container).getByRole('region', { name: 'Integration actions' });
    expect(within(actions).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    fireEvent.click(within(actions).getByRole('button', { name: 'More integration actions' }));
    expect(screen.queryByRole('menuitem', { name: /Send test event/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Export' })).not.toBeInTheDocument();
  });
});
