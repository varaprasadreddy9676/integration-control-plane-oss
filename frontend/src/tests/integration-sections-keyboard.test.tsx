import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', children: <div>Configuration form</div> },
  { key: 'payload', label: 'Payload', children: <div>Payload form</div> },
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

describe('IntegrationSections keyboard navigation', () => {
  it('exposes focusable tabs, hides unavailable tabs, and selects the clicked tab', () => {
    const onChange = vi.fn();
    render(<ControlledSections onChange={onChange} />);

    const firstTab = screen.getByRole('tab', { name: 'Basic Info' });
    const secondTab = screen.getByRole('tab', { name: 'Payload' });
    const fourthTab = screen.getByRole('tab', { name: 'Reliability' });
    expect(screen.queryByRole('tab', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(firstTab.tabIndex).toBe(0);

    secondTab.focus();
    expect(document.activeElement).toBe(secondTab);
    fireEvent.click(fourthTab);
    expect(onChange).toHaveBeenCalledWith(['reliability']);
    expect(fourthTab).toHaveAttribute('aria-selected', 'true');
  });
});
