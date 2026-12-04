import { useRef } from 'react';
import { Checkbox, Input, InputNumber, Popover, Select, Space } from "@/components/common/LegacyAntdControls";
import { Typography } from '@/components/common/LegacyTypography';
import { Icon as GatewayIcon } from '../../../../components/common/Icon';
import type { SchemaField } from '../../../../services/stages-api';
import { MonacoEditorInput } from '../../../integrations/components/MonacoEditorInput';
import { CheckScheduleEditor } from '../../../integrations/components/detail/DeliveryFollowUpSection';
import { Button } from '../../../../components/common/LegacyButton';

const { Text } = Typography;

/**
 * A runner's settings form, generated from its configSchema with the fixed set
 * of widgets (text, select, checkbox, code, key-value, rows, tags,
 * duration-list). A new runner needs no new screen.
 */

/** "status.from" reads value.status.from. */
export const getPath = (value: Record<string, any> | undefined, path: string) =>
  path
    .split('.')
    .reduce<any>((current, key) => (current === undefined || current === null ? undefined : current[key]), value);

/** A copy of `value` with `path` set; nested objects are created as needed. */
export const setPath = (value: Record<string, any> | undefined, path: string, next: unknown): Record<string, any> => {
  const [head, ...rest] = path.split('.');
  const base = { ...(value || {}) };
  if (rest.length === 0) {
    if (next === undefined) delete base[head];
    else base[head] = next;
    return base;
  }
  base[head] = setPath(base[head], rest.join('.'), next);
  return base;
};

interface WidgetProps {
  field: SchemaField;
  value: any;
  onChange: (value: any) => void;
  label: string;
  disabled?: boolean;
  dataChoices?: DataChoice[];
  templateEnabled?: boolean;
  controlId?: string;
}

export interface DataChoice {
  expression: string;
  type: string;
  sample?: unknown;
}

export const eventDataChoices = (payload: unknown): DataChoice[] => {
  const choices: DataChoice[] = [];
  const maxChoices = 200;
  const visit = (value: unknown, path: string, depth: number) => {
    if (depth > 5 || choices.length >= maxChoices || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const childPath = `${path}.${key}`;
      const type = Array.isArray(child) ? 'array' : child === null ? 'null' : typeof child;
      const sensitive = /(?:password|passwd|pwd|token|secret|api[-_]?key|authorization|cookie|credential|private[-_]?key)/i.test(key);
      const sample = sensitive ? '[hidden]' : child && typeof child === 'object' ? (Array.isArray(child) ? '[array]' : '[object]') : child;
      choices.push({ expression: childPath, type, sample });
      if (!sensitive && child && typeof child === 'object' && choices.length < maxChoices) visit(child, childPath, depth + 1);
      if (choices.length >= maxChoices) break;
    }
  };
  visit(payload, 'event', 0);
  return choices;
};

const sampleText = (value: unknown) => {
  if (value === undefined) return 'No sample value yet';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 56 ? `${text.slice(0, 53)}…` : text;
};

const DataPicker = ({ choices, onSelect, disabled, label }: { choices: DataChoice[]; onSelect: (expression: string) => void; disabled?: boolean; label: string }) => (
  <Popover
    trigger="click"
    title="Insert a value"
    content={
      <Space direction="vertical" size={4} className="console-max-width-content">
        {choices.length ? choices.map((choice) => (
          <Button
            key={choice.expression}
            type="text"
            className="console-width-full console-text-align-left"
            onClick={() => onSelect(choice.expression)}
          >
            <Space direction="vertical" size={0}>
              <Text code>{`{{ ${choice.expression} }}`}</Text>
              <Text type="secondary">{choice.type} · {sampleText(choice.sample)}</Text>
            </Space>
          </Button>
        )) : <Text type="secondary">No event fields or earlier outputs are available.</Text>}
      </Space>
    }
  >
    <Button type="text" size="small" aria-label={`${label}: Insert data expression`} disabled={disabled}>
      {'{ }'}
    </Button>
  </Popover>
);

const expressionsIn = (text: string) => [...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((match) => match[1].trim());

const unknownExpressions = (text: string, choices: DataChoice[]) => {
  const known = new Set(choices.map((choice) => choice.expression));
  return expressionsIn(text).filter((expression) => {
    const target = expression.split('??')[0].trim();
    const root = target.split(/[.\s]/)[0];
    if (root === 'delivery' || root === 'run') return false;
    if (root === 'event' && known.size === 0) return false;
    return !known.has(target);
  });
};

const TemplateText = ({ value, onChange, label, disabled, multiline, choices = [], placeholder, templateEnabled = false, controlId }: {
  value: string;
  onChange: (value: string | undefined) => void;
  label: string;
  disabled?: boolean;
  multiline?: boolean;
  choices?: DataChoice[];
  placeholder?: string;
  templateEnabled?: boolean;
  controlId?: string;
}) => {
  const insert = (expression: string) => onChange(`${value}{{ ${expression} }}`);
  const unknown = templateEnabled ? unknownExpressions(value, choices) : [];
  return (
    <Space direction="vertical" size={4} className="console-width-full">
      <Space align="start" className="console-width-full schema-form__control">
        {multiline ? (
          <Input.TextArea
            id={controlId}
            aria-label={label}
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            autoSize={{ minRows: 4, maxRows: 16 }}
            className="ui-extracted-a32b7ba7ed"
            onChange={(e) => onChange(e.target.value || undefined)}
          />
        ) : (
          <Input
            id={controlId}
            aria-label={label}
            value={value}
          placeholder={placeholder}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value || undefined)}
          />
        )}
        {templateEnabled && <DataPicker choices={choices} onSelect={insert} disabled={disabled} label={label} />}
      </Space>
      {unknown.length > 0 && (
        <Text type="danger" role="status">Unknown expressions: {unknown.map((expression) => `{{ ${expression} }}`).join(', ')}</Text>
      )}
    </Space>
  );
};

/** Rows of name -> value; an object to the runner. */
export const KeyValueEditor = ({ value, onChange, label, disabled, dataChoices = [], templateEnabled = false }: Omit<WidgetProps, 'field'>) => {
  const entries: Array<[string, string]> = Object.entries(value || {});
  const write = (next: Array<[string, string]>) => onChange(next.length ? Object.fromEntries(next) : undefined);
  return (
    <Space direction="vertical" size={6} className="console-width-full">
      {entries.map(([key, val], index) => (
        <Space key={key || `empty-${index}`} className="console-width-full" align="start">
          <Input
            aria-label={`${label} name ${index + 1}`}
            value={key}
            placeholder="Name"
            disabled={disabled}
            className="ui-extracted-3bb9bbf2f0"
            onChange={(e) => write(entries.map((entry, i) => (i === index ? [e.target.value, entry[1]] : entry)))}
          />
          <TemplateText
            label={`${label} value ${index + 1}`}
            value={val}
            disabled={disabled}
            choices={dataChoices}
            templateEnabled={templateEnabled}
            onChange={(next) => write(entries.map((entry, i) => (i === index ? [entry[0], next || ''] : entry)))}
          />
          <Button
            type="text"
            danger
            icon={<GatewayIcon name="DeleteOutlined" />}
            aria-label={`Remove ${label} ${index + 1}`}
            disabled={disabled}
            onClick={() => write(entries.filter((_, i) => i !== index))}
          />
        </Space>
      ))}
      <Button
        icon={<GatewayIcon name="PlusOutlined" />}
        size="small"
        disabled={disabled}
        aria-label={`Add ${label}`}
        onClick={() => write([...entries, ['', '']])}
      >
        Add
      </Button>
    </Space>
  );
};

const RowsEditor = ({ field, value, onChange, label, disabled, dataChoices = [], templateEnabled = false }: WidgetProps) => {
  const rows: Array<Record<string, any>> = Array.isArray(value) ? value : [];
  const rowIds = useRef(new WeakMap<object, number>());
  const nextRowId = useRef(0);
  const rowKey = (row: Record<string, any>) => {
    if (!rowIds.current.has(row)) rowIds.current.set(row, ++nextRowId.current);
    return `row-${rowIds.current.get(row)}`;
  };
  const columns = field.columns || [];
  const write = (next: Array<Record<string, any>>) => onChange(next.length ? next : undefined);
  return (
    <Space direction="vertical" size={6} className="console-width-full">
      {rows.map((row, index) => (
        <Space key={rowKey(row)} wrap align="center">
          {columns.map((column) => (
            <Widget
              key={column.name}
              field={column}
              label={`${label} ${index + 1} ${column.label}`}
              value={row[column.name]}
              disabled={disabled}
              dataChoices={dataChoices}
              templateEnabled={templateEnabled || Boolean(column.template)}
              onChange={(next) =>
                write(rows.map((current, i) => {
                  if (i !== index) return current;
                  const updated = setPath(current, column.name, next);
                  rowIds.current.set(updated, rowIds.current.get(current) || ++nextRowId.current);
                  return updated;
                }))
              }
            />
          ))}
          <Button
            type="text"
            danger
            icon={<GatewayIcon name="DeleteOutlined" />}
            aria-label={`Remove ${label} ${index + 1}`}
            disabled={disabled}
            onClick={() => write(rows.filter((_, i) => i !== index))}
          />
        </Space>
      ))}
      <Button
        icon={<GatewayIcon name="PlusOutlined" />}
        size="small"
        disabled={disabled}
        onClick={() =>
          write([
            ...rows,
            Object.fromEntries(columns.filter((c) => c.default !== undefined).map((c) => [c.name, c.default])),
          ])
        }
      >
        Add a row
      </Button>
    </Space>
  );
};

/** JSON when it parses, text otherwise (a body may be a template string). */
const CodeText = ({ value, onChange, label, disabled, field, dataChoices = [], templateEnabled = false, controlId }: WidgetProps) => {
  if (field.language === 'javascript') {
    return (
      <MonacoEditorInput
        value={value || ''}
        onChange={(next) => onChange(next)}
        height="280px"
        readOnly={disabled || field.readOnly}
      />
    );
  }
  const text =
    value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return <TemplateText
    controlId={controlId}
    label={label}
    value={text}
    disabled={disabled || field.readOnly}
    multiline
    choices={dataChoices}
    templateEnabled={templateEnabled}
    onChange={(next) => {
      if (!next?.trim()) return onChange(undefined);
      try { onChange(JSON.parse(next)); } catch { onChange(next); }
    }}
  />;
};

export const Widget = ({ field, value, onChange, label, disabled, dataChoices = [], templateEnabled = false, controlId }: WidgetProps) => {
  if (field.name === 'window') {
    const config = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return {}; } })() : value || {};
    const zones = typeof (Intl as any).supportedValuesOf === 'function'
      ? (Intl as any).supportedValuesOf('timeZone') as string[]
      : ['UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/London'];
    const timeZoneOptions = [...new Set(['patient', 'org', 'UTC', 'Asia/Kolkata', 'Asia/Calcutta', ...zones])]
      .map((zone) => ({ value: zone, label: zone }));
    return (
      <Space direction="vertical" className="console-width-full">
        <Space wrap>
          <Input
            aria-label="Window starts"
            value={config.start}
            placeholder="09:00"
            disabled={disabled}
            onChange={(event) => onChange({ ...config, start: event.target.value })}
          />
          <Input
            aria-label="Window ends"
            value={config.end}
            placeholder="17:00"
            disabled={disabled}
            onChange={(event) => onChange({ ...config, end: event.target.value })}
          />
        </Space>
        <Select
          aria-label="Window timezone"
          showSearch
          optionFilterProp="label"
          value={config.timezone ?? 'org'}
          disabled={disabled}
          options={timeZoneOptions}
          onChange={(timezone) => onChange({ ...config, timezone })}
        />
        <Select
          aria-label="Outside window"
          value={config.onOutside ?? 'delay'}
          disabled={disabled}
          options={[{ value: 'delay', label: 'Wait until the window opens' }, { value: 'skip', label: 'Skip outside the window' }]}
          onChange={(onOutside) => onChange({ ...config, onOutside })}
        />
      </Space>
    );
  }
  if (field.name === 'timezone') {
    const zones = typeof (Intl as any).supportedValuesOf === 'function'
      ? (Intl as any).supportedValuesOf('timeZone') as string[]
      : ['UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/London'];
    const options = [...new Set(['patient', 'org', 'UTC', 'Asia/Kolkata', 'Asia/Calcutta', ...zones])].map((zone) => ({ value: zone, label: zone }));
    return (
      <Select
        id={controlId}
        aria-label={label}
        showSearch
        optionFilterProp="label"
        value={value ?? 'org'}
        disabled={disabled}
        options={options}
        onChange={onChange}
      />
    );
  }
  switch (field.widget) {
    case 'select':
      return (
        <Select
          id={controlId}
          aria-label={label}
          value={value ?? field.default}
          disabled={disabled}
          className="ui-extracted-3292a37181"
          options={(field.options || []).map((option) => ({ value: option, label: option }))}
          onChange={onChange}
        />
      );
    case 'checkbox':
      return (
        <Checkbox
          id={controlId}
          aria-label={label}
          checked={Boolean(value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked || undefined)}
        >
          {field.label}
        </Checkbox>
      );
    case 'code':
      return <CodeText field={field} value={value} onChange={onChange} label={label} disabled={disabled} dataChoices={dataChoices} templateEnabled={templateEnabled} controlId={controlId} />;
    case 'key-value':
      return <KeyValueEditor value={value} onChange={onChange} label={label} disabled={disabled} dataChoices={dataChoices} templateEnabled={templateEnabled} />;
    case 'rows':
      return <RowsEditor field={field} value={value} onChange={onChange} label={label} disabled={disabled} dataChoices={dataChoices} templateEnabled={templateEnabled} />;
    case 'tags':
      return (
        <Select
          id={controlId}
          aria-label={label}
          mode="tags"
          value={Array.isArray(value) ? value.map(String) : []}
          disabled={disabled}
          className="ui-extracted-a399b9f5e4"
          tokenSeparators={[',']}
          onChange={(next: string[]) => {
            const list = field.valueType === 'number' ? next.map(Number).filter((n) => Number.isFinite(n)) : next;
            onChange(list.length ? list : undefined);
          }}
        />
      );
    case 'duration-list':
      return <CheckScheduleEditor value={value} onChange={onChange} />;
    default: // text
      return field.valueType === 'number' ? (
        <InputNumber
          id={controlId}
          aria-label={label}
          value={value}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={(next) => onChange(next ?? undefined)}
        />
      ) : (
        <TemplateText
          controlId={controlId}
          label={label}
          value={value ?? ''}
          disabled={disabled || field.readOnly}
          placeholder={field.placeholder}
          choices={dataChoices}
          templateEnabled={templateEnabled || Boolean(field.template)}
          onChange={onChange}
        />
      );
  }
};

interface SchemaFormProps {
  fields: SchemaField[];
  value?: Record<string, any>;
  onChange: (value: Record<string, any>) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
  dataChoices?: DataChoice[];
  templateFields?: string[];
}

export const SchemaForm = ({ fields, value, onChange, errors = {}, disabled, dataChoices = [], templateFields = [] }: SchemaFormProps) => (
  <Space direction="vertical" size={14} className="console-width-full">
    {fields.map((field) => {
      const id = `stage-field-${field.name}`;
      const error = errors[field.name];
      return (
        <Space key={field.name} direction="vertical" className="console-width-full">
          {field.widget !== 'checkbox' && (
            <label htmlFor={id} className="ui-extracted-30b80cec02">
              <Text strong>
                {field.label}
                {field.required ? ' *' : ''}
              </Text>
            </label>
          )}
          <Space className="console-width-full schema-form__control">
            <Widget
              controlId={id}
              field={field}
              label={field.label}
              value={getPath(value, field.name)}
              disabled={disabled}
              dataChoices={dataChoices}
              templateEnabled={field.template || templateFields.includes(field.name)}
              onChange={(next) => onChange(setPath(value, field.name, next))}
            />
          </Space>
          {field.hint && !error && (
            <Text type="secondary" className="console-type-caption">
              {field.hint}
            </Text>
          )}
          {error && (
            <Text type="danger" role="alert" className="console-caption-block">
              {error}
            </Text>
          )}
        </Space>
      );
    })}
  </Space>
);
