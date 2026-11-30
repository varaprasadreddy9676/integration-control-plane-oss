import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', children: <div>Configuration form</div> },
  { key: 'payload', label: 'Payload', children: <div>Payload form</div> },
  { key: 'authentication', label: 'Authentication', disabled: true, children: <div>Authentication form</div> },
  { key: 'reliability', label: 'Reliability', children: <div>Reliability form</div> },
];

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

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
  it('exposes focusable section buttons, hides unavailable sections, and focuses the selected section', () => {
    const onChange = vi.fn();
    render(<ControlledSections onChange={onChange} />);

    const firstButton = screen.getByRole('button', { name: 'Basic Info' });
    const secondButton = screen.getByRole('button', { name: 'Payload' });
    const fourthButton = screen.getByRole('button', { name: 'Reliability' });
    expect(screen.queryByRole('button', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(firstButton.tabIndex).toBe(0);

    secondButton.focus();
    expect(document.activeElement).toBe(secondButton);
    fireEvent.click(fourthButton);
    expect(onChange).toHaveBeenCalledWith(['reliability']);
    expect(fourthButton).toHaveAttribute('aria-current', 'true');
    expect(document.activeElement?.id).toBe('integration-section-reliability-tab');
  });
});
