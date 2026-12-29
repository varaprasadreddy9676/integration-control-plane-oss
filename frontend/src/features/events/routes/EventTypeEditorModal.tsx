import { useState, useEffect } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQueryClient } from '@tanstack/react-query';
import type { EventType, EventTypeInput } from '../../../services/api';
import { createEventType, updateEventType } from '../../../services/api';

/** Simplified field shape used in the form (matches actual backend storage) */
interface FormField {
  path: string;
  type: string;
  description: string;
  example: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** When provided, the modal is in edit mode */
  existing?: EventType | null;
  /** Pre-populated category list from current catalogue */
  categories?: string[];
  /** Create mode only: start from an event the organization already received. */
  draft?: { eventType: string; samplePayload?: Record<string, unknown> | null } | null;
}

/** Use the exact name your systems send: order.created, payment-failed and ORDER_PLACED all work. */
export const EVENT_TYPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const FIELD_TYPES = ['string', 'number', 'boolean', 'object', 'array'];

/** What must be fixed before an event type can be saved. */
export function validateEventTypeForm(values: { eventType: string; label: string }): { eventType?: string; label?: string } {
  const errors: { eventType?: string; label?: string } = {};
  if (!values.eventType.trim()) errors.eventType = 'Event type ID is required';
  else if (!EVENT_TYPE_ID_PATTERN.test(values.eventType)) errors.eventType = 'Use letters, numbers, dots, dashes, colons or underscores (e.g. order.created)';
  if (!values.label.trim()) errors.label = 'Label is required';
  return errors;
}

const emptyField = (): FormField => ({ path: '', type: 'string', description: '', example: '' });

/** Fields read from a sample payload, so nobody has to retype what the event already shows. */
export const inferFieldsFromSample = (sample: unknown, prefix = ''): FormField[] => {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return [];
  return Object.entries(sample as Record<string, unknown>).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) return inferFieldsFromSample(value, path);
    const type = Array.isArray(value) ? 'array' : value === null ? 'string' : typeof value;
    const example = Array.isArray(value) || value === null ? '' : String(value);
    return [{ path, type: FIELD_TYPES.includes(type) ? type : 'string', description: '', example }];
  });
};

/**
 * Dialog for creating or editing an org-specific event type.
 *
 * - Create: eventType ID is editable (set once, then immutable)
 * - Edit: eventType ID is read-only; all other fields can be changed
 */
export const EventTypeEditorModal = ({ open, onClose, existing, categories = [], draft = null }: Props) => {
  const queryClient = useQueryClient();

  const [values, setValues] = useState({ eventType: '', label: '', description: '', category: 'Custom', isActive: true });
  const [fieldErrors, setFieldErrors] = useState<{ eventType?: string; label?: string }>({});
  const [fields, setFields] = useState<FormField[]>([emptyField()]);
  const [samplePayloadText, setSamplePayloadText] = useState('');
  const [samplePayloadError, setSamplePayloadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isEdit = !!existing;

  useEffect(() => {
    if (!open) return;
    if (existing) {
      setValues({ eventType: existing.eventType, label: existing.label || '', description: existing.description || '', category: existing.category || 'Custom', isActive: existing.isActive !== false });
      setFields(existing.fields?.length ? (existing.fields as unknown as FormField[]) : [emptyField()]);
      setSamplePayloadText(existing.samplePayload ? JSON.stringify(existing.samplePayload, null, 2) : '');
    } else if (draft) {
      setValues({ eventType: draft.eventType, label: draft.eventType, description: '', category: 'Custom', isActive: true });
      const inferred = inferFieldsFromSample(draft.samplePayload);
      setFields(inferred.length ? inferred : [emptyField()]);
      setSamplePayloadText(draft.samplePayload ? JSON.stringify(draft.samplePayload, null, 2) : '');
    } else {
      setValues({ eventType: '', label: '', description: '', category: 'Custom', isActive: true });
      setFields([emptyField()]);
      setSamplePayloadText('');
    }
    setFieldErrors({});
    setSamplePayloadError('');
    setError('');
  }, [open, existing, draft]);

  const handleFieldChange = (index: number, key: keyof FormField, value: string) => {
    setFields((prev) => prev.map((f, i) => (i === index ? { ...f, [key]: value } : f)));
  };
  const addField = () => setFields((prev) => [...prev, emptyField()]);
  const removeField = (index: number) => setFields((prev) => prev.filter((_, i) => i !== index));

  const validateSamplePayload = () => {
    if (!samplePayloadText.trim()) {
      setSamplePayloadError('');
      return null;
    }
    try {
      const parsed = JSON.parse(samplePayloadText);
      setSamplePayloadError('');
      return parsed;
    } catch {
      setSamplePayloadError('Invalid JSON');
      return undefined; // undefined = parse error
    }
  };

  const handleSave = async () => {
    const found = validateEventTypeForm(values);
    setFieldErrors(found);
    if (found.eventType || found.label) return;
    const samplePayload = validateSamplePayload();
    if (samplePayloadText.trim() && samplePayload === undefined) return; // JSON error

    const typedFields = fields.filter((f) => f.path.trim());
    const validFields = typedFields.length ? typedFields : inferFieldsFromSample(samplePayload);
    if (validFields.length === 0) {
      setError('Add at least one field, or paste a sample payload and the fields are read from it.');
      return;
    }

    const payload: EventTypeInput = {
      eventType: values.eventType,
      label: values.label,
      description: values.description || '',
      category: values.category || 'Custom',
      isActive: values.isActive,
      fields: validFields as unknown as EventTypeInput['fields'],
      ...(samplePayload !== null && { samplePayload }),
    };

    setSaving(true);
    setError('');
    try {
      if (isEdit) {
        const { eventType: _, ...updatePayload } = payload;
        await updateEventType(existing!.eventType, updatePayload);
      } else {
        await createEventType(payload);
      }
      queryClient.invalidateQueries({ queryKey: ['eventTypeCatalog'] });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save event type');
    } finally {
      setSaving(false);
    }
  };

  const categoryOptions = Array.from(new Set([...categories, values.category, 'Custom'].filter(Boolean))).map((c) => ({ value: c, label: c }));

  return (
    <Dialog isOpen={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }} aria-label={isEdit ? `Edit ${existing?.eventType}` : 'Add event type'} purpose="form" width={760}>
      <Stack gap={3} padding={4}>
        <Text type="large">{isEdit ? `Edit: ${existing?.eventType}` : 'Add event type'}</Text>
        {error && <Banner status="error" title={error} />}

        <TextInput
          label="Event type ID"
          isRequired
          isDisabled={isEdit}
          placeholder="order.created"
          description={isEdit ? 'Event type ID cannot be changed after creation.' : 'Use the exact name your systems send, e.g. order.created or ORDER_PLACED'}
          value={values.eventType}
          status={fieldErrors.eventType ? { type: 'error', message: fieldErrors.eventType } : undefined}
          onChange={(value) => { setValues({ ...values, eventType: value }); setFieldErrors({ ...fieldErrors, eventType: undefined }); }}
        />
        <TextInput
          label="Label"
          isRequired
          placeholder="Order Placed"
          value={values.label}
          status={fieldErrors.label ? { type: 'error', message: fieldErrors.label } : undefined}
          onChange={(value) => { setValues({ ...values, label: value }); setFieldErrors({ ...fieldErrors, label: undefined }); }}
        />
        <TextArea label="Description" isOptional placeholder="Triggered when an order is placed by a customer" value={values.description} onChange={(value) => setValues({ ...values, description: value })} />
        <Stack direction="horizontal" gap={4} align="end" wrap="wrap">
          <Selector label="Category" options={categoryOptions} value={values.category} hasClear={false} onChange={(value) => setValues({ ...values, category: value ?? 'Custom' })} />
          <Switch label="Active" description="When off, this event type is not offered in new integrations. It stays in the catalog as inactive, and you can turn it on again there." value={values.isActive} onChange={(value) => setValues({ ...values, isActive: value })} />
        </Stack>

        <Stack gap={2}>
          <Stack direction="horizontal" justify="between" align="center">
            <Text weight="semibold">Fields</Text>
            <Button label="Add field" variant="secondary" size="sm" onClick={addField} />
          </Stack>
          {fields.map((field, index) => (
            <Stack key={index} direction="horizontal" gap={2} align="end" wrap="wrap">
              <TextInput label={`Field ${index + 1} path`} placeholder="path (e.g. customer.name)" value={field.path} onChange={(value) => handleFieldChange(index, 'path', value)} />
              <Selector label={`Field ${index + 1} type`} value={field.type || 'string'} options={FIELD_TYPES.map((t) => ({ value: t, label: t }))} hasClear={false} onChange={(value) => handleFieldChange(index, 'type', value ?? 'string')} />
              <TextInput label={`Field ${index + 1} description`} placeholder="description" value={field.description} onChange={(value) => handleFieldChange(index, 'description', value)} />
              <TextInput label={`Field ${index + 1} example`} placeholder="example" value={field.example} onChange={(value) => handleFieldChange(index, 'example', value)} />
              <Button label="Remove" variant="destructive" size="sm" aria-label={`Remove field ${index + 1}`} isDisabled={fields.length === 1} onClick={() => removeField(index)} />
            </Stack>
          ))}
          {fields.length === 0 && <Button label="Add first field" variant="secondary" onClick={addField} />}
        </Stack>

        <TextArea
          label="Sample payload (JSON)"
          isOptional
          description="Paste one real event. If you leave the fields above empty, they are read from it."
          placeholder={'{\n  "orderId": "ORD-123",\n  "amount": 99.99\n}'}
          value={samplePayloadText}
          status={samplePayloadError ? { type: 'error', message: samplePayloadError } : undefined}
          onChange={(value) => { setSamplePayloadText(value); setSamplePayloadError(''); }}
        />

        <Stack direction="horizontal" gap={2} justify="end">
          <Button label="Cancel" variant="secondary" isDisabled={saving} onClick={onClose} />
          <Button label={isEdit ? 'Update' : 'Create'} variant="primary" isLoading={saving} onClick={() => void handleSave()} />
        </Stack>
      </Stack>
    </Dialog>
  );
};
