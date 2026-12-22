import { useEffect, useState, type ReactNode } from 'react';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import './integration-sections.css';

export interface IntegrationSectionItem {
  key: string;
  label: string;
  disabled?: boolean;
  completed?: boolean;
  children?: ReactNode;
}

interface IntegrationSectionsProps {
  activePanels: string[];
  onChange: (keys: string[]) => void;
  items?: IntegrationSectionItem[];
}

const tabId = (key: string) => `integration-section-${key}-tab`;
const panelId = (key: string) => `integration-section-${key}-panel`;

function GreenCheck() {
  return (
    <span
      className="integration-sections__check"
      role="img"
      aria-label="Complete"
      title="Complete"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="7" fill="currentColor" fillOpacity="0.14" />
        <path
          d="M5 8.2L7.1 10.3L11.2 5.9"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

/**
 * Tabbed configuration form with a green check on each complete tab (#82 item 1).
 * Uses Astryx TabList/Tab and keeps visited panels mounted so edits survive tab switches.
 */
export const IntegrationSections = ({ activePanels, onChange, items = [] }: IntegrationSectionsProps) => {
  const visible = items.filter((item) => !item.disabled);
  const requested = activePanels[0];
  const selectedKey = visible.some((item) => item.key === requested) ? requested : visible[0]?.key;
  const [visitedKeys, setVisitedKeys] = useState<Set<string>>(() => (selectedKey ? new Set([selectedKey]) : new Set()));

  useEffect(() => {
    if (!selectedKey) return;
    setVisitedKeys((prev) => {
      if (prev.has(selectedKey)) return prev;
      const next = new Set(prev);
      next.add(selectedKey);
      return next;
    });
  }, [selectedKey]);

  if (visible.length === 0 || !selectedKey) return null;

  const handleSelect = (key: string) => {
    setVisitedKeys((prev) => new Set(prev).add(key));
    onChange([key]);
  };

  return (
    <div className="integration-sections">
      <div className="integration-sections__tabs">
        <TabList
          aria-label="Integration configuration sections"
          value={selectedKey}
          onChange={handleSelect}
          role="tablist"
          overflow="auto"
          hasDivider
          size="sm"
        >
          {visible.map((item) => (
            <Tab
              key={item.key}
              id={tabId(item.key)}
              value={item.key}
              label={item.label}
              aria-label={item.label}
              panelId={panelId(item.key)}
              endContent={item.completed ? <GreenCheck /> : undefined}
            />
          ))}
        </TabList>
      </div>
      <div className="integration-sections__panels">
        {visible.map((item) => {
          const isActive = item.key === selectedKey;
          const shouldRender = isActive || visitedKeys.has(item.key);
          return (
            <section
              key={item.key}
              id={panelId(item.key)}
              role="tabpanel"
              aria-labelledby={tabId(item.key)}
              hidden={!isActive}
              className="integration-sections__panel"
              tabIndex={isActive ? 0 : -1}
            >
              {shouldRender ? item.children : null}
            </section>
          );
        })}
      </div>
    </div>
  );
};
