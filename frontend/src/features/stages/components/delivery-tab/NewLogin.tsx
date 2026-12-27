import { useState } from 'react';
import { Input, Space } from '@/components/common/controls';
import { Button } from '../../../../components/common/LegacyButton';
import { Text } from '../../../../components/common/LegacyTypography';
import { saveCredential } from '../../../../services/stages-api';

const EMPTY = { name: '', username: '', password: '' };

/** Saves a username and password as an organization credential, without leaving the step. */
export const NewLogin = ({ onSaved }: { onSaved: (credentialRef: string) => void }) => {
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!open) {
    return <Button type="link" onClick={() => setOpen(true)}>New saved login</Button>;
  }

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const id = await saveCredential(login);
      setLogin(EMPTY);
      setOpen(false);
      onSaved(id);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The login could not be saved');
    } finally {
      setSaving(false);
    }
  };
  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => setLogin((current) => ({ ...current, [key]: event.target.value }));

  return (
    <Space direction="vertical" size={8} className="console-width-full">
      <Input aria-label="Name" placeholder="Name, for example Partner status login" value={login.name} onChange={set('name')} />
      <Input aria-label="Username" placeholder="Username or email" autoComplete="off" value={login.username} onChange={set('username')} />
      <Input.Password aria-label="Password" placeholder="Password" autoComplete="new-password" value={login.password} onChange={set('password')} />
      {error && <Text as="div" display="block" color="danger" role="alert">{error}</Text>}
      <Space size={8}>
        <Button type="primary" loading={saving} disabled={!login.name.trim() || !login.username.trim() || !login.password} onClick={() => void save()}>Save login</Button>
        <Button onClick={() => { setLogin(EMPTY); setOpen(false); }}>Cancel</Button>
      </Space>
    </Space>
  );
};
