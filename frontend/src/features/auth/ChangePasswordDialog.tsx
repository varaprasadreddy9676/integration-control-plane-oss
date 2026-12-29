import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { type FormEvent, useState } from 'react';
import { useNotify } from '../../hooks/useNotify';
import { changeMyPassword } from '../../services/auth-api';

/** Lets the signed-in person change their own password. Mounted only while open, so nothing typed is kept. */
export function ChangePasswordDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const notify = useNotify();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!current || !next) return setError('Enter your current password and a new one.');
    if (next !== repeat) return setError('The two new passwords are not the same. Type the new password again.');
    setError('');
    setIsSaving(true);
    try {
      await changeMyPassword(userId, current, next);
      notify.success('Your password was changed. You stay signed in here.');
      onClose();
    } catch (reason) {
      setError((reason as Error)?.message || 'Your password was not changed. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog isOpen onOpenChange={(open) => { if (!open && !isSaving) onClose(); }} aria-label="Change password" purpose="form" width={440}>
      <form noValidate onSubmit={(event) => void save(event)}>
        <Stack gap={3} padding={4}>
          <Text type="large">Change password</Text>
          {error && <Banner status="error" title={error} />}
          <TextInput label="Current password" type="password" autoComplete="current-password" value={current} onChange={setCurrent} />
          <TextInput
            label="New password"
            type="password"
            autoComplete="new-password"
            description="12 to 128 characters, with an uppercase letter, a lowercase letter, a number and a symbol."
            value={next}
            onChange={setNext}
          />
          <TextInput label="New password again" type="password" autoComplete="new-password" value={repeat} onChange={setRepeat} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" isDisabled={isSaving} onClick={onClose} />
            <Button label="Change password" type="submit" variant="primary" isLoading={isSaving} />
          </Stack>
        </Stack>
      </form>
    </Dialog>
  );
}
