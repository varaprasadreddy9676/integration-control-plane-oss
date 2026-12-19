import type { IntegrationRevisionSummary } from '../../../services/api';
import type { StageRun } from '../../../services/stages-api';

const toIsoOrNull = (value: unknown): string | null => {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

export type StageRunWithRevision = StageRun & {
  deliveryAttempt?: number;
  integrationRevision?: string | number | null;
};

/**
 * Find the configuration revision timestamp recorded on a delivery's stage runs
 * (or directly on the log entry), preferring the requested attempt if given.
 */
export function extractIntegrationRevisionStamp(
  runs?: StageRunWithRevision[] | null,
  fallbackRevision?: string | number | null,
  attemptNumber?: number | null
): string | number | null {
  if (Array.isArray(runs) && runs.length > 0) {
    const preferred =
      typeof attemptNumber === 'number'
        ? runs.find((run) => run.deliveryAttempt === attemptNumber && run.integrationRevision)
        : undefined;
    const withStamp = preferred ?? runs.find((run) => Boolean(run.integrationRevision));
    if (withStamp?.integrationRevision) return withStamp.integrationRevision;
  }
  return fallbackRevision ?? null;
}

/** Match a recorded revision number or configuration timestamp to an integration revision summary. */
export function matchIntegrationRevision(
  revisions: IntegrationRevisionSummary[] | undefined,
  stamp: string | number | null | undefined
): IntegrationRevisionSummary | null {
  if (!revisions?.length || stamp === null || stamp === undefined || stamp === '') return null;
  if (typeof stamp === 'number' || /^\d+$/.test(String(stamp))) {
    const num = Number(stamp);
    return revisions.find((rev) => rev.revision === num) ?? null;
  }
  const targetIso = toIsoOrNull(stamp);
  if (!targetIso) return null;
  const byConfigTimestamp = revisions.find(
    (rev) => rev.configUpdatedAt && toIsoOrNull(rev.configUpdatedAt) === targetIso
  );
  if (byConfigTimestamp) return byConfigTimestamp;
  const hasAnyConfigTimestamp = revisions.some((rev) => Boolean(rev.configUpdatedAt));
  if (!hasAnyConfigTimestamp) {
    return revisions.find((rev) => rev.createdAt && toIsoOrNull(rev.createdAt) === targetIso) ?? null;
  }
  return null;
}
