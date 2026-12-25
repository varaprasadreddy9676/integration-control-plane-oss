import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Breadcrumb } from './Breadcrumb';
import { Result } from './Result';
import { Statistic } from './Statistic';
import { Steps } from './Steps';
import { Timeline } from './Timeline';

describe('Timeline', () => {
  it('renders items in order with their dot and colour', () => {
    render(
      <Timeline
        mode="left"
        items={[
          { dot: <svg data-testid="dot" />, color: 'green', children: 'Sent' },
          { children: 'Waiting' },
        ]}
      />
    );
    const [sent, waiting] = screen.getAllByRole('listitem');
    expect(sent).toHaveTextContent('Sent');
    expect(screen.getByTestId('dot').parentElement).toHaveAttribute('data-tone', 'green');
    expect(waiting.querySelector('.ui-timeline-item-head')).toHaveAttribute('data-tone', 'blue');
  });

  it('accepts Timeline.Item children and skips empty ones', () => {
    render(
      <Timeline>
        {false}
        <Timeline.Item color="red">Failed</Timeline.Item>
      </Timeline>
    );
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('Statistic', () => {
  it('groups numbers and leaves text alone', () => {
    render(
      <>
        <Statistic title="Steps" value={1234567.25} />
        <Statistic title="Delay" value="in 2000 days" prefix={<svg data-testid="clock" />} valueStyle={{ fontSize: 20 }} />
      </>
    );
    expect(screen.getByText('1,234,567.25')).toBeInTheDocument();
    expect(screen.getByText('in 2000 days').parentElement).toHaveStyle({ fontSize: '20px' });
    expect(screen.getByTestId('clock')).toBeInTheDocument();
  });
});

describe('Breadcrumb', () => {
  it('is a named trail whose separators are not read out', () => {
    render(<Breadcrumb data-dense items={[{ title: <a href="/logs">Logs</a> }, { title: 'Failed' }]} />);
    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(trail).getByRole('link', { name: 'Logs' })).toBeInTheDocument();
    expect(within(trail).getAllByRole('listitem')).toHaveLength(2);
    expect(within(trail).getByText('/')).toHaveAttribute('aria-hidden', 'true');
    expect(trail).toHaveAttribute('data-dense', 'true');
  });
});

describe('Result', () => {
  it('shows the message as a heading with its actions', () => {
    render(<Result status="error" title="Something went wrong" subTitle="Try again" extra={[<button key="r">Refresh</button>]} />);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByText('Try again')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });
});

describe('Steps', () => {
  it('is an ordered list of titles and descriptions', () => {
    render(<Steps direction="vertical" current={-1} items={[{ title: 'Copy the secret', description: 'It starts with whsec_', icon: <svg /> }]} />);
    const step = screen.getByRole('listitem');
    expect(step).toHaveTextContent('Copy the secret');
    expect(step).toHaveTextContent('It starts with whsec_');
  });
});
