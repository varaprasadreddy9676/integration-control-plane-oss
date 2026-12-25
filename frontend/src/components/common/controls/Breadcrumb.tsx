import type { ReactNode } from 'react';
import './breadcrumb.css';

export interface BreadcrumbProps {
  /** The trail, first level first. A title is plain text or a link. */
  items: Array<{ title: ReactNode }>;
  className?: string;
  'data-dense'?: boolean;
}

// Not the Astryx Breadcrumbs: it draws every crumb without its own `href` in bold,
// and ours arrive as router links already.
export const Breadcrumb = ({ items, className, 'data-dense': dense }: BreadcrumbProps) => (
  <nav
    aria-label="Breadcrumb"
    className={['ui-breadcrumb', className].filter(Boolean).join(' ')}
    data-dense={dense}
  >
    <ol>
      {items.map((item, index) => (
        <li key={index}>
          {index > 0 && (
            <span className="ui-breadcrumb-separator" aria-hidden="true">
              /
            </span>
          )}
          <span className="ui-breadcrumb-link">{item.title}</span>
        </li>
      ))}
    </ol>
  </nav>
);
