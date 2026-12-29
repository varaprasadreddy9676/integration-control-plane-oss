import { expect, it } from 'vitest';
import { describeServerTime } from '../features/settings/BackupsRoute';

it('says what the server time is on the reader’s clock', () => {
  expect(describeServerTime('02:30', 0, 330)).toBe("24-hour time on the server's clock. That is 08:00 your time.");
  expect(describeServerTime('01:00', 330, 0)).toContain('That is 19:30 your time.');
  expect(describeServerTime('02:30', 330, 330)).toBe("24-hour time on the server's clock.");
  expect(describeServerTime('x', 0, 330)).toBe("24-hour time on the server's clock.");
});
