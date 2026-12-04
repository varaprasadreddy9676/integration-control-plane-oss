import { describe, expect, it } from 'vitest';
import {
  mappingPreview,
  mappingToScript,
  type MappingDefinition,
  type MappingRow,
} from '../features/integrations/components/visual-mapper';

describe('visual mapper serialization', () => {
  it('round-trips every helper through the generated script and stored mapping definition', () => {
    const payload = {
      name: ' Alpha ',
      qty: '4',
      date: '2024-03-04T00:00:00.000Z',
      tags: ['one', 'two'],
      code: 'A',
      first: 'hello',
      second: ' world',
      empty: '',
    };
    const rows: MappingRow[] = [
      { output: 'upper', source: 'name', fixed: '', helper: 'uppercase' },
      { output: 'lower', source: 'name', fixed: '', helper: 'lowercase' },
      { output: 'trimmed', source: 'name', fixed: '', helper: 'trim' },
      { output: 'date', source: 'date', fixed: '', helper: 'date format' },
      { output: 'number', source: 'qty', fixed: '', helper: 'number' },
      { output: 'fallback', source: 'empty', fixed: 'missing', helper: 'default if empty' },
      { output: 'joined', source: 'tags', fixed: '|', helper: 'join' },
      { output: 'translated', source: 'code', fixed: '{"A":"alpha"}', helper: 'lookup table value' },
      { output: 'combined', source: 'first', secondSource: 'second', fixed: '', helper: 'concatenate two fields' },
      { output: 'unchanged', source: 'code', fixed: '', helper: 'None' },
      { output: 'nested.value', source: 'qty', fixed: '', helper: 'number' },
    ];
    const definition: MappingDefinition = { version: 1, rows };
    const reopened = JSON.parse(JSON.stringify(definition)) as MappingDefinition;
    const expected = mappingPreview(payload, reopened.rows);
    const scriptResult = new Function('payload', mappingToScript(reopened.rows))(payload);
    expect(reopened).toEqual(definition);
    expect(scriptResult).toEqual(expected);
    expect(expected).toMatchObject({
      upper: ' ALPHA ',
      lower: ' alpha ',
      trimmed: 'Alpha',
      number: 4,
      fallback: 'missing',
      joined: 'one|two',
      translated: 'alpha',
      combined: 'hello world',
      nested: { value: 4 },
    });
  });
});

describe('visual mapper contract with the delivery runtime', () => {
  // The backend test (backend/test/tests/visual-mapper-contract.test.js) runs this same script through
  // applyTransform, so the preview, the saved script and the delivery all agree.
  it('generates the contract script and shows exactly what it produces', async () => {
    const contract = (await import('./fixtures/visual-mapper-contract.json')).default as {
      payload: unknown;
      rows: MappingRow[];
      script: string;
      expected: Record<string, unknown>;
    };
    expect(mappingToScript(contract.rows)).toBe(contract.script);
    expect(mappingPreview(contract.payload, contract.rows)).toEqual(contract.expected);
    expect(contract.expected).toMatchObject({
      age: null, // empty text is not turned into 0
      qty: 0, // a real 0 is not replaced by the default
      flag: false,
      emptyAge: 'unknown',
      missingUpper: null, // a missing field stays missing
      badDate: null, // an invalid date does not crash the delivery
    });
  });
});
