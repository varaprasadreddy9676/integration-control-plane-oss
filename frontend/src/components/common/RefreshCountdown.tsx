import { useEffect, useState } from 'react';

const formatRemaining = (ms: number): string => {
  if (ms <= 0) return 'Now';
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
};

interface CountdownToProps {
  /** ISO timestamp or ms epoch of the moment being counted down to. */
  target?: string | number | null;
  fallback?: string;
}

/**
 * "2d 5h" / "45s" until a future moment.
 *
 * Ticks once a second only when the remaining time is under two minutes —
 * above that the rendered string changes at most once a minute, so a
 * per-second tick is pure wasted render.
 */
export const CountdownTo = ({ target, fallback = '—' }: CountdownToProps) => {
  const targetMs = target ? new Date(target).getTime() : null;
  const [now, setNow] = useState(() => Date.now());
  const isNear = targetMs !== null && targetMs - now < 2 * 60 * 1000;

  useEffect(() => {
    if (!targetMs) return;
    const timer = window.setInterval(() => setNow(Date.now()), isNear ? 1000 : 30_000);
    return () => window.clearInterval(timer);
  }, [targetMs, isNear]);

  if (targetMs === null || Number.isNaN(targetMs)) return <>{fallback}</>;
  return <span className="countdown-tabular">{formatRemaining(targetMs - now)}</span>;
};

interface SecondsAgoProps {
  /** Timestamp (ms) the data was last fetched. */
  since?: number;
  prefix?: string;
}

/** "Last updated: Ns ago", ticking in its own leaf for the same reason as above. */
export const SecondsAgo = ({ since, prefix = 'Last updated:' }: SecondsAgoProps) => {
  const [secondsAgo, setSecondsAgo] = useState(0);

  useEffect(() => {
    if (!since) return;
    const tick = () => setSecondsAgo(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [since]);

  if (!since) return null;
  return (
    <span className="countdown-tabular">
      {prefix} {secondsAgo}s ago
    </span>
  );
};
