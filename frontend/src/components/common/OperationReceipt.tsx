import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { describeReplay, type ReplayResponse, type ReplayState } from '../../features/logs/utils/replayOutcome';
import * as api from '../../services/api';
import { subscribeRealtimeEvents } from '../../services/realtime-events';
import { getAuthUser } from '../../utils/auth-storage';
import { useObjectLink } from '../../utils/object-links';
import { readSafeConvenience, writeSafeConvenience } from '../../utils/workspace-storage';
import { StatusBadge, type StatusBadgeVariant } from './StatusBadge';
import './OperationReceipt.css';

export interface TrackedOperationReceipt {
  operationId: string;
  logId: string;
  state: ReplayState;
  result?: {
    partner: 'accepted' | 'rejected' | 'no_answer' | 'unknown';
    httpStatus?: number;
    logId?: string;
  };
  reason?: string;
  reasons?: string[];
  code?: string;
  recordedAt?: string;
}

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_RECEIPTS = 10;

const STATE_LABEL: Record<ReplayState, string> = {
  running: 'Pending',
  completed: 'Completed',
  failed: 'Failed',
  refused: 'Refused',
  outcome_unknown: 'Outcome unknown',
};

const STATE_TONE: Record<ReplayState, StatusBadgeVariant> = {
  running: 'warning',
  completed: 'success',
  failed: 'error',
  refused: 'warning',
  outcome_unknown: 'warning',
};

function sanitizeReceipt(logId: string, response: ReplayResponse): TrackedOperationReceipt {
  const rawResult = response.result;
  const result = rawResult
    ? {
        partner: rawResult.partner,
        ...(rawResult.httpStatus !== undefined ? { httpStatus: rawResult.httpStatus } : {}),
        ...(rawResult.logId !== undefined ? { logId: rawResult.logId } : {}),
      }
    : undefined;
  return {
    operationId: response.operationId,
    logId: String(logId),
    state: response.state,
    ...(result ? { result } : {}),
    ...(response.reason ? { reason: response.reason } : {}),
    ...(Array.isArray(response.reasons) ? { reasons: response.reasons } : {}),
    ...(response.code ? { code: response.code } : {}),
    recordedAt: new Date().toISOString(),
  };
}

function readStoredReceipts(storageKey: string | null): TrackedOperationReceipt[] {
  if (!storageKey) return [];
  const raw = readSafeConvenience<unknown>(storageKey, []);
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  return raw
    .filter((item): item is TrackedOperationReceipt => {
      if (!item || typeof item !== 'object') return false;
      const candidate = item as Partial<TrackedOperationReceipt>;
      if (!candidate.operationId || !candidate.logId || !candidate.state) return false;
      if (!candidate.recordedAt) return true;
      const ts = Date.parse(candidate.recordedAt);
      return Number.isNaN(ts) || now - ts <= RECEIPT_TTL_MS;
    })
    .slice(0, MAX_STORED_RECEIPTS);
}

function writeStoredReceipts(storageKey: string | null, receipts: TrackedOperationReceipt[]) {
  if (!storageKey) return;
  writeSafeConvenience(storageKey, receipts.slice(0, MAX_STORED_RECEIPTS));
}

export function OperationReceipt({
  receipt,
  checking = false,
  onCheckStatus,
  onDismiss,
}: {
  receipt: TrackedOperationReceipt;
  checking?: boolean;
  onCheckStatus?: () => void;
  onDismiss?: () => void;
}) {
  const objectLink = useObjectLink();
  const label = STATE_LABEL[receipt.state] ?? 'Pending';
  const variant = STATE_TONE[receipt.state] ?? 'neutral';
  const message = describeReplay(receipt);
  const deliveryId = receipt.result?.logId;

  return (
    <section
      aria-label="Operation receipt"
      aria-live="polite"
      className="operation-receipt"
      data-state={receipt.state}
    >
      <div className="operation-receipt__summary">
        <StatusBadge label={label} variant={variant} size="default" />
        <Text type="code">{receipt.operationId}</Text>
        <Text type="supporting" color="secondary">
          {message.text}
        </Text>
      </div>
      <div className="operation-receipt__actions">
        {deliveryId ? (
          <Link
            to={objectLink({ type: 'delivery', id: deliveryId, mode: 'full' })}
            className="operation-receipt__link"
          >
            View delivery
          </Link>
        ) : null}
        {(receipt.state === 'running' || receipt.state === 'outcome_unknown') && onCheckStatus ? (
          <Button
            size="sm"
            variant="secondary"
            label={checking ? 'Checking…' : 'Check status'}
            isDisabled={checking}
            onClick={onCheckStatus}
          />
        ) : null}
        {onDismiss ? <Button size="sm" variant="ghost" label="Dismiss" onClick={onDismiss} /> : null}
      </div>
    </section>
  );
}

/**
 * Tracks operation receipts bound to operationId, persists them across reload
 * scoped by user and organization, and reconciles pending receipts on mount,
 * window focus, reconnect, and realtime events without polling.
 */
export function useOperationReceipts({
  userId,
  orgId,
  onSettled,
}: {
  userId?: string | null;
  orgId?: number | null;
  onSettled?: (receipt: TrackedOperationReceipt) => void;
} = {}) {
  const resolvedUserId = userId ? String(userId) : getAuthUser()?.id ? String(getAuthUser()?.id) : '';
  const resolvedOrgId = Number(orgId) || 0;
  const storageKey = resolvedUserId && resolvedOrgId > 0 ? `operationReceipts.${resolvedUserId}.${resolvedOrgId}` : null;

  const [receipts, setReceipts] = useState<TrackedOperationReceipt[]>(() => readStoredReceipts(storageKey));
  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({});
  const receiptsRef = useRef<TrackedOperationReceipt[]>(receipts);
  receiptsRef.current = receipts;
  const inFlightRef = useRef<Set<string>>(new Set());
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  const persist = useCallback(
    (next: TrackedOperationReceipt[]) => {
      receiptsRef.current = next;
      setReceipts(next);
      writeStoredReceipts(storageKey, next);
    },
    [storageKey]
  );

  const checkReceipt = useCallback(
    async (target: TrackedOperationReceipt) => {
      const fetchReceipt = typeof api.getOperationReceipt === 'function' ? api.getOperationReceipt : null;
      if (!fetchReceipt || inFlightRef.current.has(target.operationId)) return;
      inFlightRef.current.add(target.operationId);
      setCheckingIds((prev) => ({ ...prev, [target.operationId]: true }));
      try {
        const latest = await fetchReceipt(target.logId, target.operationId);
        if (!latest || typeof latest !== 'object' || !latest.state) return;
        const nextItem = sanitizeReceipt(target.logId, latest);
        const updated = receiptsRef.current.map((item) =>
          item.operationId === target.operationId ? nextItem : item
        );
        persist(updated);
        if (target.state === 'running' && nextItem.state !== 'running') {
          onSettledRef.current?.(nextItem);
        }
      } catch {
        // Leave pending receipt visible so focus, reconnect, or user check can retry.
      } finally {
        inFlightRef.current.delete(target.operationId);
        setCheckingIds((prev) => {
          const next = { ...prev };
          delete next[target.operationId];
          return next;
        });
      }
    },
    [persist]
  );

  const reconcilePending = useCallback(async () => {
    const pending = receiptsRef.current.filter((item) => item.state === 'running');
    if (pending.length === 0) return;
    await Promise.all(pending.map((item) => checkReceipt(item)));
  }, [checkReceipt]);

  // Reload receipts when user/org scope changes, and reconcile any persisted pending receipts once.
  useEffect(() => {
    const loaded = readStoredReceipts(storageKey);
    receiptsRef.current = loaded;
    setReceipts(loaded);
    const pending = loaded.filter((item) => item.state === 'running');
    if (pending.length > 0) {
      void Promise.all(pending.map((item) => checkReceipt(item)));
    }
  }, [checkReceipt, storageKey]);

  // Event-driven reconciliation only (focus, browser reconnect, SSE stream); never polling.
  useEffect(() => {
    const handleFocus = () => {
      void reconcilePending();
    };
    const handleOnline = () => {
      void reconcilePending();
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    const unsubscribe = subscribeRealtimeEvents((event) => {
      if (event.view === 'logs' || event.view === 'all') {
        void reconcilePending();
      }
    });
    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      unsubscribe();
    };
  }, [reconcilePending]);

  const recordReceipt = useCallback(
    (logId: string, response: ReplayResponse) => {
      if (!response?.operationId) return;
      const nextItem = sanitizeReceipt(logId, response);
      const next = [nextItem, ...receiptsRef.current.filter((item) => item.operationId !== nextItem.operationId)].slice(
        0,
        MAX_STORED_RECEIPTS
      );
      persist(next);
    },
    [persist]
  );

  const dismissReceipt = useCallback(
    (operationId: string) => {
      persist(receiptsRef.current.filter((item) => item.operationId !== operationId));
    },
    [persist]
  );

  return {
    receipts,
    checkingIds,
    recordReceipt,
    checkReceipt,
    reconcilePending,
    dismissReceipt,
  };
}
