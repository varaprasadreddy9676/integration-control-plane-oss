import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', children: <div>Configuration form</div> },
  { key: 'authentication', label: 'Authentication', disabled: true, children: <div>Authentication form</div> },
  { key: 'reliability', label: 'Reliability', children: <div>Reliability form</div> },
];

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const ControlledSections = ({ onChange = vi.fn() }: { onChange?: (keys: string[]) => void }) => {
  const [activePanels, setActivePanels] = useState(['configuration']);
  return <IntegrationSections activePanels={activePanels} onChange={(keys) => { onChange(keys); setActivePanels(keys); }} items={items} />;
};

describe('IntegrationSections', () => {
  it('associates navigation buttons with their sections and keeps every section mounted', () => {
    const onChange = vi.fn();
    const { container } = render(<ControlledSections onChange={onChange} />);

    const configurationTab = screen.getByRole('button', { name: 'Basic Info' });
    const configurationPanel = container.querySelector('#integration-section-configuration-panel')!;
    expect(configurationTab).toHaveAttribute('aria-current', 'true');
    expect(configurationTab).toHaveAttribute('aria-controls', configurationPanel.id);
    expect(screen.getByText('Reliability form')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reliability' }));
    expect(onChange).toHaveBeenCalledWith(['reliability']);
    expect(screen.getByRole('button', { name: 'Reliability' })).toHaveAttribute('aria-current', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Basic Info' }));
    expect(screen.getByRole('button', { name: 'Basic Info' })).toHaveAttribute('aria-current', 'true');
    expect(container.querySelector('#integration-section-reliability-panel')).toBeInTheDocument();
  });

  it('hides disabled sections and falls back when the selected section disappears', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <IntegrationSections activePanels={['authentication']} onChange={onChange} items={items} />,
    );

    expect(screen.queryByRole('button', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Basic Info' })).toHaveAttribute('aria-current', 'true');

    rerender(
      <IntegrationSections
        activePanels={['reliability']}
        onChange={onChange}
        items={items.filter((item) => item.key !== 'reliability')}
      />,
    );
    expect(screen.getByRole('button', { name: 'Basic Info' })).toHaveAttribute('aria-current', 'true');
  });
});
