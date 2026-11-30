import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/LegacyAntdControls';
import { ThemeProvider } from '../app/theme-provider';
import { CredentialCheckButton } from '../features/integrations/routes/integrationDetail/components/CredentialCheckButton';
import { probeIntegrationCredential } from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return { ...actual, probeIntegrationCredential: vi.fn() };
});

const renderButton = (id = 'int-1') => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <App>
          <CredentialCheckButton integrationId={id} />
        </App>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('CredentialCheckButton', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks the partner and shows a refused credential with the probe', async () => {
    vi.mocked(probeIntegrationCredential).mockResolvedValue({
      outcome: 'credential-refused',
      statusCode: 401,
      durationMs: 42,
      message: 'The partner refused the credential (401/403). Rotate it or check the auth type.',
      record: {
        calls: [
          {
            id: 1,
            method: 'HEAD',
            url: 'https://partner.example.test/hooks',
            requestHeaders: { 'X-API-Key': '[REDACTED]' },
            statusCode: 401,
          },
        ],
      },
    });

    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /Check credential/i }));

    await waitFor(() => expect(probeIntegrationCredential).toHaveBeenCalled());
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    expect(screen.getByText(/Rotate it or check the auth type/)).toBeInTheDocument();
    expect(screen.getByText(/curl -X HEAD "https:\/\/partner.example.test\/hooks"/)).toBeInTheDocument();
    expect(screen.queryByText(/super-secret/)).not.toBeInTheDocument();
  });

  it('shows an accepted credential as accepted', async () => {
    vi.mocked(probeIntegrationCredential).mockResolvedValue({
      outcome: 'ok',
      statusCode: 200,
      durationMs: 12,
      message: 'The partner accepted the credential.',
      record: { calls: [] },
    });

    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /Check credential/i }));

    expect(await screen.findByText('Accepted')).toBeInTheDocument();
    expect(screen.getByText('The partner accepted the credential.')).toBeInTheDocument();
  });

  it('says why the check could not run', async () => {
    vi.mocked(probeIntegrationCredential).mockRejectedValue(new Error('Not allowed'));

    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /Check credential/i }));

    expect(await screen.findByText(/Not allowed/)).toBeInTheDocument();
  });

  it('renders nothing without an integration', () => {
    renderButton('');
    expect(screen.queryByRole('button', { name: /Check credential/i })).not.toBeInTheDocument();
  });
});
