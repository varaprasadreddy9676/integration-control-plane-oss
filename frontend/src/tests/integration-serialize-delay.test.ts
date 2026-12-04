import { describe, expect, it } from 'vitest';
import { serializeIntegrationInput } from '../services/api';

describe('integration request body', () => {
  it('sends the wait between destinations set on the integration', () => {
    expect(serializeIntegrationInput({ actionDelayMs: 3000 } as any).actionDelayMs).toBe(3000);
    expect(serializeIntegrationInput({ actionDelayMs: null } as any).actionDelayMs).toBeNull();
  });
});
