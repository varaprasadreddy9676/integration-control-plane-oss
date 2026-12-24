import type { ReactNode } from 'react';
import { PageHeader, type PageHeaderProps } from './PageHeader';

type PageTemplateProps = Omit<PageHeaderProps, 'title'> & {
  /** Omit only in an embedded section, where the parent owns the page title. */
  title?: string;
  className?: string;
  children: ReactNode;
  contentClassName?: string;
};

export const PageTemplate = ({
  children,
  contentClassName,
  className,
  title,
  ...headerProps
}: PageTemplateProps) => {
  return (
    // The app shell already provides the page's one main landmark.
    <div className={['page-template', className].filter(Boolean).join(' ')} data-testid="page-template">
      {title ? <PageHeader title={title} {...headerProps} /> : null}
      <div className={['page-template__content', contentClassName].filter(Boolean).join(' ')}>{children}</div>
    </div>
  );
};
