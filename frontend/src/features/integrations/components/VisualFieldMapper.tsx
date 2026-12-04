import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  MAPPING_HELPERS,
  mappingPreview,
  mappingToScript,
  sourcePaths,
  type MappingDefinition,
  type MappingRow,
} from './visual-mapper';

const previewText = (payload: unknown, rows: MappingRow[]): string => {
  if (!rows.length) return JSON.stringify(payload, null, 2);
  try {
    return JSON.stringify(mappingPreview(payload, rows), null, 2);
  } catch (error) {
    return `This mapping cannot run on the sample event: ${error instanceof Error ? error.message : String(error)}`;
  }
};

export function VisualFieldMapper({
  payload,
  definition,
  onChange,
  onWriteCode,
}: {
  payload: unknown;
  definition: MappingDefinition;
  onChange: (definition: MappingDefinition, script: string) => void;
  onWriteCode: () => void;
}) {
  const paths = sourcePaths(payload);
  const update = (index: number, key: keyof MappingRow, value: string) => {
    const rows = definition.rows.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row));
    onChange({ ...definition, rows }, rows.length ? mappingToScript(rows) : '');
  };
  const addAll = () => {
    const rows = paths.map((path) => ({ output: path, source: path, fixed: '', helper: 'None' as const }));
    onChange({ version: 1, rows }, rows.length ? mappingToScript(rows) : '');
  };
  const rows = definition.rows;
  return (
    <VStack gap={4}>
      <HStack align="start" gap={4} wrap="wrap">
        <Card padding={3} className="visual-mapper__fields">
          <VStack gap={2}>
            <Heading level={3}>Sample event fields</Heading>
            <Text color="secondary">Choose a field as the source for an output.</Text>
            <details open>
              <summary>Fields in this sample</summary>
              <VStack gap={1}>
                {paths.map((path) => {
                  const value = path.split('.').reduce((current: any, part) => current?.[part], payload);
                  return (
                    <Text key={path} type="supporting">
                      {path} · {Array.isArray(value) ? 'array' : typeof value} · {JSON.stringify(value)}
                    </Text>
                  );
                })}
              </VStack>
            </details>
          </VStack>
        </Card>
        <VStack gap={3} className="visual-mapper__outputs">
          <HStack gap={2} wrap="wrap">
            <Button label="Add all fields" variant="secondary" onClick={addAll} />
            <Button
              label="Send the event as it is"
              variant="secondary"
              onClick={() => onChange({ version: 1, rows: [] }, '')}
            />
            <Button label="Write code instead" variant="ghost" onClick={onWriteCode} />
          </HStack>
          <Text color="secondary">Map sample event fields to the message sent to the destination.</Text>
          {rows.map((row, index) => (
            <HStack key={index} align="start" gap={2} wrap="wrap" className="visual-mapper__row">
              <TextInput label="Output name" value={row.output} onChange={(value) => update(index, 'output', value)} />
              <label className="easy-create__label">
                Source
                <select value={row.source} onChange={(event) => update(index, 'source', event.target.value)}>
                  <option value="">Fixed value</option>
                  {paths.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </select>
              </label>
              {!row.source && (
                <TextInput label="Fixed value" value={row.fixed} onChange={(value) => update(index, 'fixed', value)} />
              )}
              <label className="easy-create__label">
                Helper
                <select value={row.helper} onChange={(event) => update(index, 'helper', event.target.value)}>
                  {MAPPING_HELPERS.map((helper) => (
                    <option key={helper}>{helper}</option>
                  ))}
                </select>
              </label>
              {row.helper === 'concatenate two fields' && (
                <label className="easy-create__label">
                  Second field
                  <select
                    value={row.secondSource || ''}
                    onChange={(event) => update(index, 'secondSource', event.target.value)}
                  >
                    {paths.map((path) => (
                      <option key={path} value={path}>
                        {path}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {['default if empty', 'join', 'lookup table value'].includes(row.helper) && (
                <TextInput
                  label={
                    row.helper === 'lookup table value'
                      ? 'Lookup values (JSON)'
                      : row.helper === 'join'
                        ? 'Separator'
                        : 'Fallback value'
                  }
                  value={row.fixed}
                  onChange={(value) => update(index, 'fixed', value)}
                />
              )}
              {!row.output.trim() && (
                <Text role="alert" color="secondary" className="visual-mapper__note">
                  Add an output name.
                </Text>
              )}
              {row.helper === 'lookup table value' &&
                row.fixed.trim() &&
                (() => {
                  try {
                    JSON.parse(row.fixed);
                    return null;
                  } catch {
                    return (
                      <Text role="alert" color="secondary">
                        Enter lookup values as valid JSON.
                      </Text>
                    );
                  }
                })()}
              <Button
                className="visual-mapper__remove"
                label="Remove"
                variant="ghost"
                onClick={() => {
                  const next = rows.filter((_, rowIndex) => index !== rowIndex);
                  onChange({ ...definition, rows: next }, next.length ? mappingToScript(next) : '');
                }}
              />
            </HStack>
          ))}
          <Button
            label="Add output field"
            variant="secondary"
            onClick={() => {
              const next = [...rows, { output: '', source: paths[0] || '', fixed: '', helper: 'None' as const }];
              onChange({ ...definition, rows: next }, mappingToScript(next));
            }}
          />
        </VStack>
      </HStack>
      <VStack gap={2}>
        <Heading level={3}>Live message preview</Heading>
        <pre className="easy-create__sample">
          {previewText(payload, rows)}
        </pre>
      </VStack>
    </VStack>
  );
}
