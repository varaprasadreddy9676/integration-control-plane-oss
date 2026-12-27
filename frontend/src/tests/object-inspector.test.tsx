import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

describe('ObjectInspector', () => {
  it('supports keyboard-resizable width, full-page link, Escape close, and object tabs', async () => {
    const { ObjectInspector } = await import('../components/common/ObjectInspector');
    const onClose = vi.fn();
    const onWidthChange = vi.fn();

    function Wrapper() {
      const [width, setWidth] = useState(50);
      return (
        <ObjectInspector
          ariaLabel="Delivery inspector"
          title="Sample delivery"
          width={width}
          onWidthChange={(next) => {
            setWidth(next);
            onWidthChange(next);
          }}
          fullPageTo="/logs/log-1?orgId=33"
          onClose={onClose}
          tabsIdPrefix="sample-delivery"
          tabsAriaLabel="Delivery sections"
          tabs={[
            { key: 'input', label: 'Input', children: <div>Input body</div> },
            { key: 'output', label: 'Output', children: <div>Output body</div> },
            { key: 'calls', label: 'Calls', children: <div>Calls list</div> },
            { key: 'changes', label: 'Changes', children: <div>Changes diff</div> },
          ]}
          initialTab="input"
        />
      );
    }

    render(
      <ThemeProvider>
        <MemoryRouter>
          <Wrapper />
        </MemoryRouter>
      </ThemeProvider>
    );

    const aside = screen.getByRole('complementary', { name: 'Delivery inspector' });
    const divider = screen.getByRole('separator', { name: 'Inspector width' });
    expect(divider).toHaveAttribute('aria-valuenow', '50');

    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(onWidthChange).toHaveBeenLastCalledWith(51);
    fireEvent.doubleClick(divider);
    expect(onWidthChange).toHaveBeenLastCalledWith(50);

    expect(screen.getByRole('link', { name: 'Full page' })).toHaveAttribute('href', '/logs/log-1?orgId=33');

    expect(screen.getByRole('tab', { name: 'Input' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Calls' }));
    expect(screen.getByText('Calls list')).toBeVisible();

    fireEvent.keyDown(aside, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
