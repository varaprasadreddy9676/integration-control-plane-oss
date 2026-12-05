import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Divider as AntdDivider } from 'antd';
import { LegacyDivider } from './Divider';

vi.mock('@astryxdesign/core/Divider', () => ({
  Divider: ({ orientation, label }: { orientation: string; label?: React.ReactNode }) => (
    <div data-testid="astryx-divider" data-orientation={orientation}>{label}</div>
  ),
}));

describe('LegacyDivider', () => {
  it('renders with Astryx by default', () => {
    render(<LegacyDivider />);
    expect(screen.getByTestId('astryx-divider')).toHaveAttribute('data-orientation', 'horizontal');
  });

  it('maps vertical type and preserves children as the label', () => {
    render(<LegacyDivider type="vertical">Section</LegacyDivider>);
    expect(screen.getByTestId('astryx-divider')).toHaveTextContent('Section');
    expect(screen.getByTestId('astryx-divider')).toHaveAttribute('data-orientation', 'vertical');
  });

  it('uses Ant Design for the unsupported left alignment', () => {
    const { container } = render(<LegacyDivider orientation="left">Advanced</LegacyDivider>);
    expect(container.querySelector('.ant-divider')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-divider')).not.toBeInTheDocument();
  });

  it('uses Ant Design for className styling', () => {
    const { container } = render(<LegacyDivider className="custom-divider" />);
    expect(container.querySelector('.custom-divider')).toBeInTheDocument();
    expect(container.querySelector('.ant-divider')).toBeInTheDocument();
  });

  it('matches Ant Design fallback rendering for unsupported props', () => {
    const { container } = render(<LegacyDivider plain>Plain</LegacyDivider>);
    expect(container.querySelector('.ant-divider')).toBeInTheDocument();
    expect(container.querySelector('.ant-divider-plain')).toBeInTheDocument();
    expect(AntdDivider).toBeTruthy();
  });
});
