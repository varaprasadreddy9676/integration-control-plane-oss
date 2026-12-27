import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ saveCredential: vi.fn(async () => 'cred_new') }));
vi.mock('../services/stages-api', async (original) => ({ ...(await original<any>()), ...api }));

import { StepSignIn } from '../features/stages/components/delivery-tab/StepSignIn';
import type { CredentialOption, StageConfig } from '../services/stages-api';

type Auth = StageConfig['auth'];
const credentials: CredentialOption[] = [
  { placeholderId: 'cred_1', name: 'Partner login', provider: 'Partner', environment: 'production', status: 'PROVIDED', fields: [{ key: 'username' }, { key: 'password' }] },
];

const Harness = ({ initial, onAuth, onSaved }: { initial?: Auth; onAuth: (auth: Auth) => void; onSaved?: () => void }) => {
  const [auth, setAuth] = useState<Auth>(initial);
  return (
    <StepSignIn auth={auth} credentials={credentials} url="https://api.example.com/report" onCredentialSaved={onSaved}
      onChange={(next) => { setAuth(next); onAuth(next); }} />
  );
};

const chosen: Auth = { credentialRef: 'cred_1', headers: { Authorization: 'Bearer {{ credential.password }}' }, allowedOrigins: ['https://api.example.com'] };

describe('signing in for a token first', () => {
  it('starts from sensible settings and sends the token it gets back', async () => {
    const onAuth = vi.fn();
    render(<Harness initial={chosen} onAuth={onAuth} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Sign in first to get a token/ }));
    expect(onAuth).toHaveBeenLastCalledWith({
      credentialRef: 'cred_1',
      allowedOrigins: ['https://api.example.com'],
      headers: { Authorization: 'Bearer {{ credential.token }}' },
      signIn: { url: '', body: { username: '{{ credential.username }}', password: '{{ credential.password }}' }, tokenPath: 'access_token', validForSeconds: 1800 },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Sign-in address' }), { target: { value: 'https://login.example.com/auth' } });
    expect(onAuth.mock.lastCall![0].signIn.url).toBe('https://login.example.com/auth');
    expect(onAuth.mock.lastCall![0].allowedOrigins).toEqual(['https://api.example.com', 'https://login.example.com']);
  });

  it('goes back to sending the saved value when switched off', () => {
    const onAuth = vi.fn();
    render(<Harness initial={{ ...chosen, headers: { Authorization: 'Bearer {{ credential.token }}' }, signIn: { url: 'https://api.example.com/login', body: { a: 'b' }, tokenPath: 'access' } }} onAuth={onAuth} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Sign in first to get a token/ }));
    expect(onAuth.mock.lastCall![0].signIn).toBeUndefined();
    expect(onAuth.mock.lastCall![0].headers.Authorization).not.toContain('credential.token');
  });
});

describe('saving a login from the step', () => {
  it('saves what was typed and picks it, without keeping the password on the step', async () => {
    const onAuth = vi.fn();
    const onSaved = vi.fn();
    render(<Harness initial={{ credentialRef: '', headers: {}, allowedOrigins: ['https://api.example.com'] }} onAuth={onAuth} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'New saved login' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chat login' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Username' }), { target: { value: 'ops@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 's3cret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save login' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.saveCredential).toHaveBeenCalledWith({ name: 'Chat login', username: 'ops@example.com', password: 's3cret' });
    expect(onAuth.mock.lastCall![0].credentialRef).toBe('cred_new');
    expect(JSON.stringify(onAuth.mock.calls)).not.toContain('s3cret');
  });
});
