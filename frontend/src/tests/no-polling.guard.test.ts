import { describe, expect, it } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const sourceRoot = path.resolve(import.meta.dirname, '..');
const CLOCK_ONLY = new Set(['components/common/RefreshCountdown.tsx', 'components/common/LiveRunNotice.tsx']);

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    if (!/\.(ts|tsx|js|jsx)$/.test(entry.name) || file.includes(`${path.sep}tests${path.sep}`)) return [];
    return [file];
  }));
  return nested.flat();
}

describe('browser data refresh policy', () => {
  it('contains no query polling or recurring data refresh timers', async () => {
    const violations: string[] = [];
    for (const file of await sourceFiles(sourceRoot)) {
      const relative = path.relative(sourceRoot, file).split(path.sep).join('/');
      const source = await readFile(file, 'utf8');
      if (/\brefetchInterval\b|\buseRealtimeInterval\b/.test(source)) violations.push(`${relative}: query polling`);
      if (!CLOCK_ONLY.has(relative) && /\b(?:window\.)?setInterval\s*\(/.test(source)) violations.push(`${relative}: interval timer`);
    }
    expect(violations).toEqual([]);
  });
});
