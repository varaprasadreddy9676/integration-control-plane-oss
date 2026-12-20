import { Modal } from '@/components/common/LegacyAntdControls';
import { Icon as GatewayIcon } from '../common/Icon';
import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { searchRecords, type RecordSearchResponse, type RecordSearchResult } from '../../services/api';

interface NavItem {
  key: string;
  icon: React.ReactNode;
  label: string;
  groupLabel: string;
  aliases?: string[];
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  navGroups: Array<{
    label: string;
    items: Array<{ key: string; icon: React.ReactNode; label: string; aliases?: string[] }>;
  }>;
  onNavigate: (path: string) => void;
}

const RECENT_KEY = 'cmd-palette-recent';
const MAX_RECENT = 6;

function getRecent(): Array<{ key: string; label: string; groupLabel: string }> {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
}

function saveRecent(item: { key: string; label: string; groupLabel: string }) {
  try {
    const prev = getRecent().filter((r) => r.key !== item.key);
    localStorage.setItem(RECENT_KEY, JSON.stringify([item, ...prev].slice(0, MAX_RECENT)));
  } catch {
    // ignore
  }
}

const KIND_LABEL: Record<RecordSearchResult['kind'], string> = {
  integration: 'Integration',
  job: 'Scheduled job',
  delivery: 'Delivery',
  event: 'Event',
};
const MIN_RECORD_TERM = 2;

type RecordSearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; data: RecordSearchResponse }
  | { status: 'error'; message: string };

type Row =
  | { type: 'page'; item: NavItem }
  | { type: 'search' }
  | { type: 'record'; record: RecordSearchResult };

export function CommandPalette({ open, onClose, navGroups, onNavigate }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [recordSearch, setRecordSearch] = useState<RecordSearchState>({ status: 'idle' });
  const searchToken = useRef(0);

  const allItems: NavItem[] = useMemo(
    () => navGroups.flatMap((group) => group.items.map((item) => ({ ...item, groupLabel: group.label }))),
    [navGroups]
  );

  const recentItems = useMemo(() => {
    if (!open) return [];
    return getRecent()
      .map((r) => allItems.find((item) => item.key === r.key))
      .filter((item): item is NavItem => !!item);
  }, [open, allItems]);

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.groupLabel.toLowerCase().includes(q) ||
        item.aliases?.some(alias => alias.toLowerCase().includes(q)) ||
        item.key.toLowerCase().includes(q)
    );
  }, [query, allItems]);

  const displayItems = query.trim() ? filtered : recentItems;

  const canSearchRecords = query.trim().length >= MIN_RECORD_TERM;
  const records = recordSearch.status === 'done' ? recordSearch.data.results : [];
  const rows: Row[] = useMemo(
    () => [
      ...displayItems.map((item): Row => ({ type: 'page', item })),
      ...(canSearchRecords ? [{ type: 'search' } as Row] : []),
      ...records.map((record): Row => ({ type: 'record', record })),
    ],
    [displayItems, canSearchRecords, records]
  );

  // Records are only searched when the person asks, never on each keystroke, and the term is sent in the body.
  const runRecordSearch = useCallback(async () => {
    const term = query.trim();
    if (term.length < MIN_RECORD_TERM) return;
    const token = ++searchToken.current;
    setRecordSearch({ status: 'loading' });
    try {
      const data = await searchRecords(term);
      if (token === searchToken.current) setRecordSearch({ status: 'done', data });
    } catch (error) {
      if (token === searchToken.current) {
        setRecordSearch({ status: 'error', message: (error as Error)?.message || 'Search failed. Try again.' });
      }
    }
  }, [query]);

  const openRecord = useCallback(
    (record: RecordSearchResult) => {
      onNavigate(record.link);
      onClose();
      setQuery('');
    },
    [onNavigate, onClose]
  );

  const handleNavigate = useCallback(
    (item: NavItem) => {
      saveRecent({ key: item.key, label: item.label, groupLabel: item.groupLabel });
      onNavigate(item.key);
      onClose();
      setQuery('');
    },
    [onNavigate, onClose]
  );

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    setCursor(0);
    searchToken.current += 1;
    setRecordSearch({ status: 'idle' });
  }, [query]);

  useEffect(() => {
    if (!open) {
      searchToken.current += 1;
      setRecordSearch({ status: 'idle' });
    }
  }, [open]);

  const activateRow = (row: Row | undefined) => {
    if (!row) return;
    if (row.type === 'page') handleNavigate(row.item);
    else if (row.type === 'record') openRecord(row.record);
    else void runRecordSearch();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === 'Enter') {
      activateRow(rows[cursor]);
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${cursor}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={560}
      className="command-palette-modal ui-extracted-47c5867e12"
      styles={{
        mask: {
          background: 'rgba(0,0,0,0.55)',
        },
      }}

    >
      {/* Search row */}
      <div className="command-palette-search-row">
        <GatewayIcon size="md" name="SearchOutlined" className="command-palette-placeholder-icon" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search pages…"
          className="command-palette-search-input"
          autoComplete="off"
          spellCheck={false}
        />
        <kbd className="command-palette-kbd">ESC</kbd>
      </div>

      {/* Results */}
      <div ref={listRef} className="command-palette-results">
        {displayItems.length === 0 && !canSearchRecords && (
          <div className="command-palette-empty">
            <GatewayIcon name="SearchOutlined" className="command-palette-empty-icon" />
            <span className="command-palette-empty-label">Start typing to search pages and records</span>
          </div>
        )}

        {displayItems.length > 0 && (
          <div className="command-palette-section-label">
            {query.trim() ? `${filtered.length} page${filtered.length !== 1 ? 's' : ''}` : 'Recent'}
          </div>
        )}

        {displayItems.map((item, index) => {
          const isActive = cursor === index;
          return (
            <div
              key={item.key}
              data-idx={index}
              onClick={() => handleNavigate(item)}
              onMouseEnter={() => setCursor(index)}
              className="command-palette-item"
              data-active={isActive}
            >
              <span className={`command-palette-item-icon${isActive ? ' is-active' : ''}`}>{item.icon}</span>
              <span className="console-flex-min-width-0">
                <span className="command-palette-item-label" data-active={isActive}>
                  {item.label}
                </span>
                <span className="command-palette-item-group">{item.groupLabel}</span>
              </span>
              {isActive && <GatewayIcon size="xsm" name="EnterOutlined" className="command-palette-enter-icon" />}
            </div>
          );
        })}

        {canSearchRecords && (
          <>
            <div className="command-palette-section-label">Records</div>
            <div
              role="button"
              tabIndex={-1}
              data-idx={displayItems.length}
              onClick={() => void runRecordSearch()}
              onMouseEnter={() => setCursor(displayItems.length)}
              className="command-palette-item"
              data-active={cursor === displayItems.length}
            >
              <span className={`command-palette-item-icon${cursor === displayItems.length ? ' is-active' : ''}`}>
                <GatewayIcon size="md" name="SearchOutlined" />
              </span>
              <span className="console-flex-min-width-0">
                <span className="command-palette-item-label" data-active={cursor === displayItems.length}>
                  Search records
                </span>
                <span className="command-palette-item-group">
                  Integrations, jobs, deliveries and events you can view. Press Enter to search.
                </span>
              </span>
            </div>
            {recordSearch.status === 'loading' && (
              <div role="status" className="command-palette-section-label">
                Searching records…
              </div>
            )}
            {recordSearch.status === 'error' && (
              <div role="alert" className="command-palette-section-label">
                {recordSearch.message}
              </div>
            )}
            {recordSearch.status === 'done' && recordSearch.data.restricted && (
              <div role="status" className="command-palette-section-label">
                {recordSearch.data.restricted.message}
              </div>
            )}
            {recordSearch.status === 'done' && !recordSearch.data.restricted && records.length === 0 && (
              <div role="status" className="command-palette-section-label">
                No records match. Names, ids and event types are searched; addresses and phone numbers are not.
              </div>
            )}
            {recordSearch.status === 'done' && recordSearch.data.limited && (
              <div role="status" className="command-palette-section-label">
                Showing the first few matches. Use a longer term to narrow the search.
              </div>
            )}
            {records.map((record, i) => {
              const index = displayItems.length + 1 + i;
              const isActive = cursor === index;
              return (
                <div
                  key={`${record.kind}-${record.id}`}
                  data-idx={index}
                  onClick={() => openRecord(record)}
                  onMouseEnter={() => setCursor(index)}
                  className="command-palette-item"
                  data-active={isActive}
                >
                  <span className="console-flex-min-width-0">
                    <span className="command-palette-item-label" data-active={isActive}>
                      {record.title}
                    </span>
                    <span className="command-palette-item-group">
                      {KIND_LABEL[record.kind]}
                      {record.subtitle ? ` · ${record.subtitle}` : ''}
                    </span>
                  </span>
                  {isActive && <GatewayIcon size="xsm" name="EnterOutlined" className="command-palette-enter-icon" />}
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Footer */}
      <div className="command-palette-footer">
        {(
          [
            ['↑↓', 'navigate'],
            ['↵', 'select'],
            ['esc', 'close'],
          ] as const
        ).map(([key, desc]) => (
          <span key={key} className="command-palette-shortcut">
            <kbd className="command-palette-kbd">{key}</kbd>
            <span className="command-palette-shortcut-label">{desc}</span>
          </span>
        ))}
      </div>
    </Modal>
  );
}
