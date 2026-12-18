import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useState } from 'react';
import { FieldGrid } from '../../../components/common/FieldGrid';
import { type EntityErrors, type EntityValues, validateEntity } from './model';

interface Props {
  kind: 'org' | 'unit';
  mode: 'create' | 'edit';
  isOpen: boolean;
  title: string;
  initial: EntityValues;
  isSaving: boolean;
  onClose: () => void;
  onSave: (values: EntityValues) => void | Promise<void>;
}

/** One form for creating and editing organizations and units. */
export function EntityDialog({ kind, mode, isOpen, title, initial, isSaving, onClose, onSave }: Props) {
  const [values, setValues] = useState<EntityValues>(initial);
  const [errors, setErrors] = useState<EntityErrors>({});
  useEffect(() => {
    if (isOpen) {
      setValues(initial);
      setErrors({});
    }
  }, [isOpen, initial]);

  const set = (change: Partial<EntityValues>) => {
    setValues((prev) => ({ ...prev, ...change }));
    setErrors((prev) => ({ ...prev, ...(change.phone !== undefined ? { phone: undefined } : {}), ...Object.fromEntries(Object.keys(change).map((k) => [k, undefined])) }));
  };
  const status = (key: keyof EntityErrors) => (errors[key] ? { type: 'error' as const, message: errors[key] as string } : undefined);
  const noun = kind === 'org' ? 'organization' : 'unit';

  const submit = () => {
    const found = validateEntity(kind, mode, values);
    setErrors(found);
    if (Object.keys(found).length) return;
    void onSave(values);
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} aria-label={title} purpose="form" width={720}>
      <Stack gap={3} padding={4}>
        <Text type="large">{title}</Text>
        <FieldGrid>
          {mode === 'create' && kind === 'org' && (
            <NumberInput label="Org ID" min={1} placeholder="Auto" description="Leave blank to assign the next free ID." value={values.id} onChange={(value) => set({ id: value })} />
          )}
          {mode === 'create' && kind === 'unit' && <NumberInput label="RID" isRequired min={1} value={values.id} status={status('id')} onChange={(value) => set({ id: value })} />}
          <TextInput label="Name" isRequired placeholder={kind === 'org' ? 'e.g. Northstar Health' : 'Unit name'} value={values.name} status={status('name')} onChange={(value) => set({ name: value })} />
          <TextInput label="Code" isRequired placeholder="ACME" description={kind === 'org' ? 'A short unique identifier for this organization, shown in reports.' : undefined} value={values.code} status={status('code')} onChange={(value) => set({ code: value })} />
          <TextInput label="Contact email" isOptional placeholder="ops@example.test" description={kind === 'org' ? 'Receives failure alert emails unless an override is set.' : undefined} value={values.email} onChange={(value) => set({ email: value })} />
          <TextInput label="Phone" isOptional placeholder="+1 555 0100" value={values.phone} status={status('phone')} onChange={(value) => set({ phone: value })} />
          <TextInput label="Address" isOptional value={values.address} onChange={(value) => set({ address: value })} />
          <TextInput label="Tags" isOptional placeholder="e.g. pilot, eu" description={`Comma separated, used to filter ${kind === 'org' ? 'the directory' : 'units'}.`} value={values.tags} onChange={(value) => set({ tags: value })} />
          <TextInput label="Region" isOptional placeholder="e.g. ap-south" value={values.region} onChange={(value) => set({ region: value })} />
          <TextInput label="Timezone" isOptional placeholder="e.g. Asia/Kolkata" value={values.timezone} onChange={(value) => set({ timezone: value })} />
        </FieldGrid>
        <Stack direction="horizontal" gap={2} justify="end">
          <Button label="Cancel" variant="secondary" onClick={onClose} />
          <Button label={mode === 'create' ? `Create ${noun}` : 'Save'} variant="primary" isLoading={isSaving} onClick={submit} />
        </Stack>
      </Stack>
    </Dialog>
  );
}
