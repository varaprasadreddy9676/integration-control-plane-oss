import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LegacyTooltip } from './Tooltip';

vi.mock('antd', () => ({
  Tooltip: ({ children, onClick }: { children: React.ReactNode; onClick?: React.MouseEventHandler }) => (
    <div data-testid="antd-tooltip" onClick={onClick}>{children}</div>
  ),
}));

vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children, content, placement, delay, hasHoverIndication }: any) => (
    <div data-testid="astryx-tooltip" data-placement={placement} data-delay={delay} data-hover={hasHoverIndication}>
      {children}<span>{content}</span>
    </div>
  ),
}));

describe('LegacyTooltip', () => {
  it('renders with Astryx and maps content and placement', () => {
    render(<LegacyTooltip title="Helpful detail" placement="bottomLeft"><button>Action</button></LegacyTooltip>);
    expect(screen.getByTestId('astryx-tooltip')).toHaveAttribute('data-placement', 'below');
    expect(screen.getByText('Helpful detail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Action' })).toBeInTheDocument();
  });

  it('maps the explicit Ant Design delay from seconds to milliseconds', () => {
    render(<LegacyTooltip title="Help" mouseEnterDelay={0.4}><button>Action</button></LegacyTooltip>);
    expect(screen.getByTestId('astryx-tooltip')).toHaveAttribute('data-delay', '400');
  });

  it('does not indicate hover on the trigger', () => {
    render(<LegacyTooltip title="Help"><button>Action</button></LegacyTooltip>);
    expect(screen.getByTestId('astryx-tooltip')).toHaveAttribute('data-hover', 'false');
  });

  it('uses Ant Design for the unsupported custom trigger', () => {
    render(<LegacyTooltip title="Help" trigger="click"><button>Action</button></LegacyTooltip>);
    expect(screen.getByTestId('antd-tooltip')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-tooltip')).not.toBeInTheDocument();
  });

  it('preserves a click handler injected by a wrapping Ant Design control', () => {
    const onClick = vi.fn();
    render(<LegacyTooltip title="Help" onClick={onClick}><button>Action</button></LegacyTooltip>);
    screen.getByRole('button', { name: 'Action' }).click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('antd-tooltip')).toBeInTheDocument();
  });
});
