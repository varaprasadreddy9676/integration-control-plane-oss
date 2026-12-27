import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('../features/stages/components/delivery-tab/DeliveryStagesSection', () => ({ DeliveryStagesSection: () => <p>the steps list</p> }));
vi.mock('../features/stages/canvas/WorkflowCanvas', () => ({ WorkflowCanvas: () => <p>the diagram</p> }));
vi.mock('../components/common/controls', async (original) => ({
  ...(await original<any>()),
  Form: { Item: ({ children }: any) => <>{children}</> },
}));

import { DeliveryTab } from '../features/stages/components/delivery-tab/DeliveryTab';
import { deliveriesOf } from '../features/stages/deliveryTargets';
import { RevealCredentialsContext, RevealSavedValues } from '../features/integrations/routes/integrationDetail/components/RevealSavedValues';

const form = { getFieldValue: () => [], getFieldsValue: () => ({}) } as any;
const tab = (actions: Array<{ name: string }>) => (
  <ThemeProvider>
    <DeliveryTab form={form} targets={deliveriesOf({ actions })} context={() => ({})} stepsOnCards />
  </ThemeProvider>
);

describe('steps of an integration with one destination', () => {
  it('lists them, so a step can be added', () => {
    render(tab([]));
    expect(screen.getByText('the steps list')).toBeInTheDocument();
  });

  it('leaves them to the destination cards when there are several', () => {
    render(tab([{ name: 'a' }, { name: 'b' }]));
    expect(screen.queryByText('the steps list')).not.toBeInTheDocument();
  });
});

describe('hidden sign-in values', () => {
  const shown = (reveal: (() => void) | undefined, values: unknown) =>
    render(<ThemeProvider><RevealCredentialsContext.Provider value={reveal}><RevealSavedValues values={values} /></RevealCredentialsContext.Provider></ThemeProvider>);

  it('offers to show them to someone allowed to', () => {
    const reveal = vi.fn();
    shown(reveal, { headers: { Authorization: '********' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show saved values' }));
    expect(reveal).toHaveBeenCalled();
  });

  it('says why they cannot be seen otherwise, and says nothing when none are hidden', () => {
    shown(undefined, { headers: { Authorization: '********' } });
    expect(screen.getByText(/Only a super administrator/)).toBeInTheDocument();
    shown(vi.fn(), { headers: { Authorization: 'typed just now' } });
    expect(screen.queryByRole('button', { name: 'Show saved values' })).not.toBeInTheDocument();
  });
});
