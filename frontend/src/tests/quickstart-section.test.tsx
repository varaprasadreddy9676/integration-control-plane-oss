import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import QuickstartSection from '../features/landing/sections/QuickstartSection';

describe('landing quickstart', () => {
  it('shows the no-env laptop command, VPS installer, and setup wizard without create-user steps', () => {
    render(<QuickstartSection />);

    expect(screen.getByText(/docker compose up -d/)).toBeInTheDocument();
    expect(screen.getByText(/raw\.githubusercontent\.com.*install\.sh \| sudo bash/)).toBeInTheDocument();
    expect(screen.getByText(/localhost:80\/integration-gateway\/setup/)).toBeInTheDocument();
    expect(screen.queryByText(/create-user\.js/)).not.toBeInTheDocument();
  });
});
