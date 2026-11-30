export interface WaitPreviewConfig {
  untilTime?: string;
  timezone?: string;
  window?: { start?: string; end?: string; timezone?: string } | string;
}

const partsInZone = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
};

const localInstant = (year: number, month: number, day: number, hour: number, minute: number, timeZone: string) => {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let candidate = target;
  for (let index = 0; index < 4; index += 1) {
    const parts = partsInZone(new Date(candidate), timeZone);
    const represented = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)
    );
    const correction = target - represented;
    if (correction === 0) break;
    candidate += correction;
  }
  const actual = partsInZone(new Date(candidate), timeZone);
  if (Number(actual.hour) !== hour || Number(actual.minute) !== minute) return null;
  return new Date(candidate);
};

export const nextWaitOccurrences = (config: WaitPreviewConfig, now = new Date()): Date[] => {
  let windowConfig: { start?: string; end?: string; timezone?: string } | undefined;
  if (typeof config.window === 'string') {
    try { windowConfig = JSON.parse(config.window) as { start?: string; end?: string; timezone?: string }; } catch { return []; }
  } else {
    windowConfig = config.window;
  }
  const time = config.untilTime || windowConfig?.start;
  const zone = config.timezone || windowConfig?.timezone;
  const match = typeof time === 'string' ? time.match(/^(\d{2}):(\d{2})$/) : null;
  if (!match || !zone || zone === 'patient' || zone === 'org') return [];
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return [];
  try {
    const today = partsInZone(now, zone);
    const dayZero = Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day));
    const result: Date[] = [];
    for (let offset = 0; offset < 10 && result.length < 5; offset += 1) {
      const day = new Date(dayZero + offset * 86_400_000);
      const next = localInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute, zone);
      if (next && next.getTime() > now.getTime()) result.push(next);
    }
    return result;
  } catch {
    return [];
  }
};
