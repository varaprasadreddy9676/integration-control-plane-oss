import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SendingPausedBanner } from '../app/SendingPausedBanner';

describe('SendingPausedBanner', () => {
  it('shows the information when paused', () => {
    render(<SendingPausedBanner paused />);
    expect(screen.getByText('Sending is paused on this instance. Nothing is delivered, polled or emailed until an administrator turns it on.')).toBeTruthy();
  });

  it('renders nothing otherwise', () => {
    const { container } = render(<SendingPausedBanner paused={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
