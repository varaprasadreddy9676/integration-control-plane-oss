import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', completed: true, children: <div>Configuration form</div> },
  { key: 'delivery', label: 'Steps (1)', completed: false, children: <div>Steps form</div> },
  { key: 'authentication', label: 'Authentication', disabled: true, children: <div>Authentication form</div> },
  { key: 'reliability', label: 'Reliability', completed: true, children: <div>Reliability form</div> },
];

const Controlled = ({ initial = ['configuration'] }: { initial?: string[] }) => {
  const [activePanels, setActivePanels] = useState(initial);
  return <IntegrationSections activePanels={activePanels} onChange={setActivePanels} items={items} />;
};

describe('IntegrationSections tabbed form (#82 item 1)', () => {
  it('renders a tablist with green check indicators on complete tabs', () => {
    render(<Controlled />);

    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Basic Info' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Steps (1)' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Reliability' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getAllByLabelText('Complete')).toHaveLength(2);
  });

  it('switches visible panel when selecting another tab', () => {
    render(<Controlled />);
    expect(screen.getByText('Configuration form')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Reliability' }));
    expect(screen.getByRole('tab', { name: 'Reliability' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Reliability form')).toBeVisible();
  });

  it('falls back to the first visible tab when the requested one is disabled', () => {
    render(<IntegrationSections activePanels={['authentication']} onChange={() => {}} items={items} />);

    expect(screen.getByRole('tab', { name: 'Basic Info' })).toHaveAttribute('aria-selected', 'true');
  });

  it('ignores a disabled section entirely', () => {
    render(<Controlled />);

    expect(screen.queryByRole('tab', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(screen.queryByText('Authentication form')).not.toBeInTheDocument();
  });
});
