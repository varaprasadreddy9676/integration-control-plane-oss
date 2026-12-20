import { Dialog } from '@astryxdesign/core/Dialog';
import { LoadingState, PartialState } from '../common/ConsoleStates';
import { APIError, searchRecords, type RecordSearchResponse, type SearchRecord } from '../../services/api';
import { buildObjectLink } from '../../utils/object-links';
import { Icon as GatewayIcon } from '../common/Icon';
import { useState, useMemo, useEffect, useRef } from 'react';

interface NavItem {
  key: string;
  icon: React.ReactNode;
  label: string;
  groupLabel: string;
  aliases?: string[];
}

interface CommandPaletteProps {
  open: boolean;
  orgId?: number;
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

const kinds = [
  ['integration', 'Integrations'],
  ['job', 'Jobs'],
  ['delivery', 'Deliveries'],
  ['event', 'Events'],
] as const;

function recordPath(record: SearchRecord, orgId: number) {
  if (record.kind === 'delivery') {
    return buildObjectLink(
      { type: 'delivery', id: record.id, mode: 'full' },
      {
        orgId,
        preserveFilters: true,
        filters: { search: null },
      }
    );
  }
  if (record.kind === 'integration' && record.subtitle.startsWith('Inbound')) {
    return buildObjectLink({ type: 'integration', id: record.id, direction: 'INBOUND' }, { orgId });
  }
  const [path, filters] = record.link.split('?');
  const params = new URLSearchParams({ orgId: String(orgId) });
  for (const [key, value] of new URLSearchParams(filters)) {
    if (key === 'eventId') params.set(key, value);
  }
  return `${path}?${params}`;
}

export function CommandPalette(props: CommandPaletteProps) {
  // A scope change or close discards both the input and any pending response.
  return props.open ? <PaletteContent key={props.orgId} {...props} /> : null;
}

function PaletteContent({ orgId, onClose, navGroups, onNavigate }: CommandPaletteProps) {
  const [response, setResponse] = useState<RecordSearchResponse | 'failed' | 'limited'>();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const allItems: NavItem[] = useMemo(
    () => navGroups.flatMap((group) => group.items.map((item) => ({ ...item, groupLabel: group.label }))),
    [navGroups]
  );

  const recentItems = useMemo(() => {
    return getRecent()
      .map((r) => allItems.find((item) => item.key === r.key))
      .filter((item): item is NavItem => !!item);
  }, [allItems]);

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.groupLabel.toLowerCase().includes(q) ||
        item.aliases?.some((alias) => alias.toLowerCase().includes(q)) ||
        item.key.toLowerCase().includes(q)
    );
  }, [query, allItems]);

  const term = query.trim();
  const scoped = orgId !== undefined && orgId > 0;
  const pending = scoped && term.length >= 2 && !response;
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!scoped || term.length < 2) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await searchRecords(orgId, term);
        if (active) setResponse(result.orgId === orgId ? result : 'failed');
      } catch (error) {
        if (active) setResponse(error instanceof APIError && error.statusCode === 429 ? 'limited' : 'failed');
      }
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [orgId, scoped, term]);

  const pages = term ? filtered : recentItems;
  const groups: Array<{ label: string; items: NavItem[] }> = [{ label: term ? 'Pages' : 'Recent', items: pages }];
  const data = typeof response === 'object' ? response : undefined;
  if (scoped && data && !data.restricted) {
    for (const [kind, label] of kinds) {
      const items = data.results
        .filter((record) => record.kind === kind)
        .map((record) => ({
          key: recordPath(record, orgId),
          label: record.title || label,
          groupLabel: record.subtitle,
          icon: <GatewayIcon name="SearchOutlined" />,
        }));
      groups.push({ label, items });
    }
  }
  const displayItems = groups.flatMap((group) => group.items);
  const handleNavigate = (item: NavItem) => {
    if (pages.includes(item)) saveRecent({ key: item.key, label: item.label, groupLabel: item.groupLabel });
    onNavigate(item.key);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, Math.max(0, displayItems.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === 'Enter') {
      if (displayItems[cursor]) handleNavigate(displayItems[cursor]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${cursor}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor, displayItems.length]);

  const label = scoped ? 'Search pages and records' : 'Search pages';
  let hint = data?.restricted?.message;
  if (!hint) {
    if (scoped && term.length < 2) hint = 'Enter at least two characters to search records.';
    else if (data?.limited) hint = 'Enter three characters to search by name.';
    else if (!displayItems.length) hint = term ? 'No results found.' : 'Start typing to search pages.';
  }
  let offset = 0;
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-label={label}
      width={560}
      padding={0}
    >
      {/* Search row */}
      <div className="command-palette-search-row">
        <GatewayIcon size="md" name="SearchOutlined" className="command-palette-placeholder-icon" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            if (e.target.value.trim() !== term) setResponse(undefined);
            setQuery(e.target.value);
            setCursor(0);
          }}
          aria-label={label}
          aria-controls="palette-options"
          aria-activedescendant={displayItems[cursor] ? `palette-option-${cursor}` : undefined}
          maxLength={64}
          onKeyDown={handleKeyDown}
          placeholder={`${label}…`}
          className="command-palette-search-input"
          autoComplete="off"
          spellCheck={false}
        />
        <kbd className="command-palette-kbd">ESC</kbd>
      </div>

      {/* Results */}
      <div ref={listRef} className="command-palette-results">
        <div id="palette-options" role="listbox" aria-label="Search results">
          {groups.map((group) => {
            if (!group.items.length) return null;
            const start = offset;
            offset += group.items.length;
            return (
              <div key={group.label} role="group" aria-label={group.label}>
                <div className="command-palette-section-label">{group.label}</div>
                {group.items.map((item, position) => {
                  const index = start + position;
                  const isActive = cursor === index;
                  return (
                    <div
                      key={item.key}
                      id={`palette-option-${index}`}
                      role="option"
                      aria-selected={isActive}
                      data-idx={index}
                      onClick={() => handleNavigate(item)}
                      onMouseEnter={() => setCursor(index)}
                      className="command-palette-item"
                      data-active={isActive}
                    >
                      {/* Icon */}
                      <span className={`command-palette-item-icon${isActive ? ' is-active' : ''}`}>{item.icon}</span>

                      {/* Text */}
                      <span className="console-flex-min-width-0">
                        <span className="command-palette-item-label" data-active={isActive}>
                          {item.label}
                        </span>
                        <span className="command-palette-item-group">{item.groupLabel}</span>
                      </span>

                      {/* Enter hint */}
                      {isActive && (
                        <GatewayIcon size="xsm" name="EnterOutlined" className="command-palette-enter-icon" />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div aria-live="polite">
          {pending ? (
            <LoadingState />
          ) : response === 'limited' ? (
            <PartialState detail="Wait a moment before searching again." />
          ) : response === 'failed' ? (
            <PartialState detail="Record search is unavailable." />
          ) : hint ? (
            <div className="command-palette-section-label">{hint}</div>
          ) : null}
        </div>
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
    </Dialog>
  );
}
