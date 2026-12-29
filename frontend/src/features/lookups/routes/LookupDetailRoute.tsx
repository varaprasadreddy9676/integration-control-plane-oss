import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { useNavigateWithParams } from '../../../utils/navigation';
import { getLookup, createLookup, updateLookup, getLookupTypes } from '../../../services/api';
import { useTenant } from '../../../app/tenant-context';
import type { Lookup } from '../../../mocks/types';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { ConfigSection } from '../../../components/common/ConfigSection';
import { FieldGrid } from '../../../components/common/FieldGrid';
import { StatePanel } from '../../../components/common/StatePanel';
import { useNotify } from '../../../hooks/useNotify';
import { usePermissions } from '../../../hooks/usePermissions';

export interface LookupForm {
  type: string;
  sourceId: string;
  sourceLabel: string;
  targetId: string;
  targetLabel: string;
  orgUnitRid: string;
  isActive: boolean;
}

const EMPTY: LookupForm = { type: '', sourceId: '', sourceLabel: '', targetId: '', targetLabel: '', orgUnitRid: 'parent', isActive: true };

/** What must be fixed before a mapping can be saved. */
export function validateLookup(form: LookupForm): Partial<Record<keyof LookupForm, string>> {
  const errors: Partial<Record<keyof LookupForm, string>> = {};
  if (!form.type.trim()) errors.type = 'Enter a mapping type';
  if (!form.sourceId.trim()) errors.sourceId = 'Enter a source code';
  else if (form.sourceId.length > 255) errors.sourceId = 'Source code must be 255 characters or fewer';
  if (form.sourceLabel.length > 500) errors.sourceLabel = 'Source label must be 500 characters or fewer';
  if (!form.targetId.trim()) errors.targetId = 'Enter a target code';
  else if (form.targetId.length > 255) errors.targetId = 'Target code must be 255 characters or fewer';
  if (form.targetLabel.length > 500) errors.targetLabel = 'Target label must be 500 characters or fewer';
  return errors;
}

export const LookupDetailRoute = () => {
  const { id } = useParams<{ id: string }>();
  const isEditMode = id !== 'new';
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const { tenant, orgId } = useTenant();
  const readOnly = !usePermissions().editLookups();
  const [form, setForm] = useState<LookupForm>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof LookupForm, string>>>({});
  const [isSaving, setIsSaving] = useState(false);

  const { data: lookup, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['lookup', orgId, id],
    queryFn: () => getLookup(id!),
    enabled: isEditMode && orgId > 0,
    staleTime: 30_000,
  });

  const { data: typesData } = useQuery({
    queryKey: ['lookup-types', orgId],
    queryFn: getLookupTypes,
    staleTime: 5 * 60 * 1000,
  });

  const types = typesData?.types || [];
  const units = tenant?.childEntities || [];

  useEffect(() => {
    if (lookup && isEditMode) {
      setForm({
        type: lookup.type,
        sourceId: lookup.source.id,
        sourceLabel: lookup.source.label || '',
        targetId: lookup.target.id,
        targetLabel: lookup.target.label || '',
        orgUnitRid: lookup.orgUnitRid == null ? 'parent' : String(lookup.orgUnitRid),
        isActive: lookup.isActive,
      });
    }
  }, [lookup, isEditMode]);

  const patch = (change: Partial<LookupForm>) => {
    setForm((prev) => ({ ...prev, ...change }));
    setErrors((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(change).map((key) => [key, undefined])) }));
  };
  const status = (key: keyof LookupForm) => (errors[key] ? { type: 'error' as const, message: errors[key] as string } : undefined);

  const save = async () => {
    const found = validateLookup(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    setIsSaving(true);
    try {
      const lookupData: Partial<Lookup> = {
        type: form.type.trim(),
        source: { id: form.sourceId, label: form.sourceLabel || undefined },
        target: { id: form.targetId, label: form.targetLabel || undefined },
        orgUnitRid: form.orgUnitRid === 'parent' ? null : Number(form.orgUnitRid),
        isActive: form.isActive,
      };
      if (isEditMode) {
        await updateLookup(id!, lookupData);
        notify.success('Mapping saved');
      } else {
        await createLookup(lookupData);
        notify.success('Mapping created');
      }
      queryClient.invalidateQueries({ queryKey: ['lookups'] });
      queryClient.invalidateQueries({ queryKey: ['lookup-types'] });
      navigate('/lookups');
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'The mapping could not be saved. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const saveLabel = isEditMode ? 'Save changes' : 'Create mapping';
  const locked = readOnly || isSaving;

  return (
    <PageTemplate
      className="lookup-editor-workspace"
      title={isEditMode ? 'Edit mapping' : 'New mapping'}
      description={isEditMode ? 'Change which code is sent in place of another.' : 'Say which code to send in place of another.'}
      breadcrumb={[{ label: 'Lookup tables', path: '/lookups' }, { label: isEditMode ? 'Edit mapping' : 'New mapping' }]}
      compact
    >
      {isEditMode && orgId <= 0 ? (
        <StatePanel glyph="searching" title="Select an organization to edit this mapping" actions={<Button label="Back to lookup tables" variant="secondary" onClick={() => navigate('/lookups')} />} />
      ) : isEditMode && isLoading ? (
        <StatePanel glyph="connecting" title="Loading mapping" size="compact" />
      ) : isEditMode && isError ? (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Mapping could not be loaded"
          description={error instanceof Error ? error.message : 'The request failed. Try again.'}
          actions={<Button label="Retry" variant="secondary" onClick={() => refetch()} />}
        />
      ) : isEditMode && !lookup ? (
        <StatePanel
          glyph="searching"
          title="Mapping not found"
          description="It may have been removed or may not belong to the selected organization."
          actions={<Button label="Back to lookup tables" variant="secondary" onClick={() => navigate('/lookups')} />}
        />
      ) : (
        <form
          id="lookup-editor-form"
          className="lookup-editor-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <ConfigSection title="Mapping type" description="The group of codes this mapping belongs to.">
            <Stack gap={3}>
              <TextInput label="Type" isRequired placeholder="For example VISIT_TYPE" description="Integrations use this exact name to find the mapping. Type a new name or pick an existing one." isDisabled={locked} value={form.type} status={status('type')} onChange={(value) => patch({ type: value })} />
              {types.length > 0 && (
                <Selector
                  label="Existing types"
                  placeholder="Pick an existing type"
                  hasClear
                  isDisabled={locked}
                  value={types.includes(form.type) ? form.type : null}
                  options={types.map((type) => ({ label: type, value: type }))}
                  onChange={(value) => { if (value) patch({ type: value }); }}
                />
              )}
            </Stack>
          </ConfigSection>

          <div className="lookup-editor-columns">
            <ConfigSection title="Source system">
              <Stack gap={3}>
                <TextInput label="Source code" isRequired placeholder="For example OP" description="The code as it arrives in the message." isDisabled={locked} value={form.sourceId} status={status('sourceId')} onChange={(value) => patch({ sourceId: value })} />
                <TextInput label="Source label" isOptional placeholder="For example Outpatient" description="A readable name for people. It does not affect matching." isDisabled={locked} value={form.sourceLabel} status={status('sourceLabel')} onChange={(value) => patch({ sourceLabel: value })} />
              </Stack>
            </ConfigSection>
            <ConfigSection title="Target system">
              <Stack gap={3}>
                <TextInput label="Target code" isRequired placeholder="For example AMB" description="The code that is sent instead." isDisabled={locked} value={form.targetId} status={status('targetId')} onChange={(value) => patch({ targetId: value })} />
                <TextInput label="Target label" isOptional placeholder="For example Ambulatory" description="A readable name for people." isDisabled={locked} value={form.targetLabel} status={status('targetLabel')} onChange={(value) => patch({ targetLabel: value })} />
              </Stack>
            </ConfigSection>
          </div>

          <ConfigSection title="Scope and status" description="A mapping for one unit is used before the mapping for the whole organization.">
            <FieldGrid minWidth={280}>
              <Selector
                label="Applies to"
                isDisabled={locked}
                value={form.orgUnitRid}
                options={[
                  { label: 'Whole organization (default)', value: 'parent' },
                  ...units.map((entity) => ({ label: `${entity.name} (unit ${entity.rid})`, value: String(entity.rid) })),
                  // A unit that is no longer listed stays visible instead of looking like nothing was chosen.
                  ...(form.orgUnitRid !== 'parent' && !units.some((entity) => String(entity.rid) === form.orgUnitRid)
                    ? [{ label: `Unit ${form.orgUnitRid}`, value: form.orgUnitRid }]
                    : []),
                ]}
                onChange={(value) => patch({ orgUnitRid: value ?? 'parent' })}
              />
              <Switch label="Active" description="Inactive mappings are kept but not used when messages are sent." isDisabled={locked} value={form.isActive} onChange={(value) => patch({ isActive: value })} />
            </FieldGrid>
          </ConfigSection>

          <div className="lookup-editor-footer">
            <Text color="secondary">Fields marked optional may be left blank.</Text>
            <Stack direction="horizontal" gap={2}>
              <Button label="Cancel" variant="secondary" onClick={() => navigate('/lookups')} />
              {!readOnly && <Button label={saveLabel} variant="primary" isLoading={isSaving} isDisabled={isEditMode && (!lookup || isLoading || isError)} onClick={() => void save()} />}
            </Stack>
          </div>
        </form>
      )}
    </PageTemplate>
  );
};
