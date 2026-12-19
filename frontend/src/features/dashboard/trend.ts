/**
 * What the dashboard says about a change from the previous window (issue #21). The server decides
 * whether a comparison exists and in what unit; this only words it.
 */

export type ChangeKind = 'percent' | 'points';

export interface MetricChange {
  kind: ChangeKind;
  value: number | null;
}

export interface PeriodComparison {
  available: boolean;
  reason: 'no_data' | 'incomplete' | null;
  window?: { start: string; end: string };
  changes: Partial<Record<'total' | 'successful' | 'failed' | 'skipped' | 'successRate', MetricChange>>;
}

export const NO_COMPARISON_NOTE = 'No comparison: not enough history';
export const COMPARISON_LABEL = 'vs previous period';

/** The change a tile shows, or undefined when there is nothing honest to show. */
export const changeFor = (
  comparison: PeriodComparison | null | undefined,
  key: keyof PeriodComparison['changes']
): MetricChange | undefined => {
  if (!comparison?.available) return undefined;
  const change = comparison.changes[key];
  return change && change.value !== null && Number.isFinite(change.value) ? change : undefined;
};

/** "+12.5%" for a volume, "+1.2 pts" for a rate. Zero is "0.0%" / "0.0 pts"; no sign on zero. */
export const formatChange = (change: MetricChange): string => {
  const sign = change.value! > 0 ? '+' : change.value! < 0 ? '−' : '';
  const size = Math.abs(change.value!).toFixed(1);
  return change.kind === 'points' ? `${sign}${size} pts` : `${sign}${size}%`;
};

/** The words next to a change: "vs previous period" only when the previous window is real. */
export const comparisonLabel = (comparison: PeriodComparison | null | undefined): string =>
  comparison?.available ? COMPARISON_LABEL : '';

/** One line under the tiles saying why there is no trend, when there is none. */
export const comparisonNote = (comparison: PeriodComparison | null | undefined): string =>
  comparison && !comparison.available ? NO_COMPARISON_NOTE : '';
