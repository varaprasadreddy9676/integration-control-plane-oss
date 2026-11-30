import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IntegrationSections } from '../features/integrations/routes/integrationDetail/components/IntegrationSections';

const items = [
  { key: 'configuration', label: 'Basic Info', children: <div>Configuration form</div> },
  { key: 'delivery', label: 'Steps (1)', children: <div>Steps form</div> },
  { key: 'authentication', label: 'Authentication', disabled: true, children: <div>Authentication form</div> },
  { key: 'reliability', label: 'Reliability', children: <div>Reliability form</div> },
];

const Controlled = ({ initial = ['configuration'] }: { initial?: string[] }) => {
  const [activePanels, setActivePanels] = useState(initial);
  return <IntegrationSections activePanels={activePanels} onChange={setActivePanels} items={items} />;
};

describe('IntegrationSections as one document', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('shows every section on the page at once, with its heading', () => {
    render(<Controlled />);

    expect(screen.getByRole('heading', { name: 'Basic Info' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Steps (1)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reliability' })).toBeInTheDocument();
    expect(screen.getByText('Configuration form')).toBeInTheDocument();
    expect(screen.getByText('Steps form')).toBeInTheDocument();
    expect(screen.getByText('Reliability form')).toBeInTheDocument();
  });

  it('is not a tab strip: no tablist, no hidden panels', () => {
    render(<Controlled />);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('scrolls to a section from the table of contents and reports it', () => {
    render(<Controlled />);
    fireEvent.click(screen.getByRole('button', { name: 'Reliability' }));

    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reliability' })).toHaveAttribute('aria-current', 'true');
  });

  it('falls back to the first visible section when the requested one is disabled', () => {
    render(<IntegrationSections activePanels={['authentication']} onChange={() => {}} items={items} />);

    expect(screen.getByRole('button', { name: 'Basic Info' })).toHaveAttribute('aria-current', 'true');
  });

  it('ignores a disabled section entirely', () => {
    render(<Controlled />);

    expect(screen.queryByRole('heading', { name: 'Authentication' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Authentication' })).not.toBeInTheDocument();
  });

  it('scrolls to a section requested from elsewhere', async () => {
    const { rerender } = render(
      <IntegrationSections activePanels={['configuration']} onChange={() => {}} items={items} />
    );
    rerender(<IntegrationSections activePanels={['reliability']} onChange={() => {}} items={items} />);

    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reliability' })).toHaveAttribute('aria-current', 'true'));
  });
});
