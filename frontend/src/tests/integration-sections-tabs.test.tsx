import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', children: <div>Configuration form</div> },
  { key: 'authentication', label: 'Authentication', disabled: true, children: <div>Authentication form</div> },
  { key: 'reliability', label: 'Reliability', children: <div>Reliability form</div> },
];

const ControlledSections = ({ onChange = vi.fn() }: { onChange?: (keys: string[]) => void }) => {
  const [activePanels, setActivePanels] = useState(['configuration']);
  return (
    <IntegrationSections
      activePanels={activePanels}
      onChange={(keys) => {
        onChange(keys);
        setActivePanels(keys);
      }}
      items={items}
    />
  );
};

describe('IntegrationSections', () => {
  it('associates tabs with their panels and keeps visited panels mounted', () => {
    const onChange = vi.fn();
    const { container } = render(<ControlledSections onChange={onChange} />);

    const configurationTab = screen.getByRole('tab', { name: 'Basic Info' });
    const configurationPanel = container.querySelector('#integration-section-configuration-panel')!;
    expect(configurationTab).toHaveAttribute('aria-selected', 'true');
    expect(configurationTab).toHaveAttribute('aria-controls', configurationPanel.id);

    fireEvent.click(screen.getByRole('tab', { name: 'Reliability' }));
    expect(onChange).toHaveBeenCalledWith(['reliability']);
    expect(screen.getByRole('tab', { name: 'Reliability' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Reliability form')).toBeVisible();

    fireEvent.click(screen.getByRole('tab', { name: 'Basic Info' }));
    expect(screen.getByRole('tab', { name: 'Basic Info' })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('#integration-section-reliability-panel')).toBeInTheDocument();
    expect(screen.getByText('Reliability form')).toBeInTheDocument();
  });

  it('hides disabled sections and falls back when the selected section disappears', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <IntegrationSections activePanels={['authentication']} onChange={onChange} items={items} />
    );

    expect(screen.queryByRole('tab', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Basic Info' })).toHaveAttribute('aria-selected', 'true');

    rerender(
      <IntegrationSections
        activePanels={['reliability']}
        onChange={onChange}
        items={items.filter((item) => item.key !== 'reliability')}
      />
    );
    expect(screen.getByRole('tab', { name: 'Basic Info' })).toHaveAttribute('aria-selected', 'true');
  });
});
