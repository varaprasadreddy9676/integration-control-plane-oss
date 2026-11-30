import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import './integration-sections.css';

export interface IntegrationSectionItem {
  key: string;
  label: string;
  disabled?: boolean;
  children?: ReactNode;
}

interface IntegrationSectionsProps {
  activePanels: string[];
  onChange: (keys: string[]) => void;
  items?: IntegrationSectionItem[];
}

const panelId = (key: string) => `integration-section-${key}-panel`;
const headingId = (key: string) => `integration-section-${key}-heading`;

/**
 * The integration document: every section on one page, in order, each with a
 * heading. The nav beside it is a table of contents that scrolls to a section —
 * not a tab strip, because a tab strip hides most of the document behind a click
 * and asks the reader to remember what they have not seen yet.
 *
 * Sections stay mounted (they are one form), so state survives scrolling, and
 * `onOpenTab(key)` elsewhere on the page can still bring a section into view.
 */
export const IntegrationSections = ({ activePanels, onChange, items = [] }: IntegrationSectionsProps) => {
  const visible = items.filter((item) => !item.disabled);
  const requested = activePanels[0];
  const activeKey = visible.some((item) => item.key === requested) ? requested : visible[0]?.key;
  const [current, setCurrent] = useState<string | undefined>(activeKey);
  const navRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // A jump from elsewhere (the canvas's fixed steps) selects and scrolls.
  useEffect(() => {
    if (!requested || requested === current) return;
    if (!visible.some((item) => item.key === requested)) return;
    setCurrent(requested);
    document.getElementById(panelId(requested))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    // `current` is intentionally omitted: this reacts to an outside request only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);

  const goTo = (key: string) => {
    setCurrent(key);
    onChange([key]);
    document.getElementById(panelId(key))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    navRefs.current[key]?.focus({ preventScroll: true });
  };

  if (visible.length === 0) return null;

  return (
    <div className="integration-sections">
      <nav className="integration-sections__nav" aria-label="Integration configuration sections">
        {visible.map((item) => (
          <button
            key={item.key}
            ref={(node) => {
              navRefs.current[item.key] = node;
            }}
            type="button"
            id={`integration-section-${item.key}-tab`}
            aria-controls={panelId(item.key)}
            aria-current={current === item.key ? 'true' : undefined}
            className="integration-sections__nav-item"
            onClick={() => goTo(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="integration-sections__body">
        {visible.map((item) => (
          <section
            key={item.key}
            id={panelId(item.key)}
            className="integration-sections__section"
            aria-labelledby={headingId(item.key)}
          >
            <h2 id={headingId(item.key)} className="integration-sections__heading">
              {item.label}
            </h2>
            {item.children}
          </section>
        ))}
      </div>
    </div>
  );
};
