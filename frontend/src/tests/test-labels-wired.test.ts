import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// Issue #22: the screens that run tests use the shared names, not their own wording.
describe('test actions use the shared labels', () => {
  it('the audit trail insert is named for what it writes', () => {
    const text = source('../features/events/routes/EventAuditRoute.tsx');
    expect(text).toContain('TEST_LABELS.insertLiveTestEvents');
    expect(text).toContain('AUDIT_TRAIL_WARNING');
    expect(text).not.toContain('Add Test Events');
  });
  it('the scheduled job preview says it only queries and transforms, and that a script is not executed', () => {
    const text = source('../features/scheduled-jobs/routes/ScheduledJobDetailRoute.tsx');
    expect(text).toContain('TEST_LABELS.previewQueryAndTransform');
    expect(text).toContain('TEST_LABELS.scriptNotExecuted');
    expect(text).not.toContain('>\n                    Dry Run');
  });
  it('the step run is named a simulation of the saved steps', () => {
    expect(source('../features/stages/components/delivery-tab/StageQuickRun.tsx')).toContain('TEST_LABELS.simulateSavedSteps');
  });
});
