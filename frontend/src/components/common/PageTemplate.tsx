import type { ReactNode } from 'react';
import { PageHeader, type PageHeaderProps } from './PageHeader';

// Only an embedded section can omit its heading. The parent owns the page title.
type PageTemplateProps = Omit<PageHeaderProps, 'title'> &
  ({ title: string; as?: 'main' | 'div' } | { as: 'div'; title?: undefined }) & {
    className?: string;
    children: ReactNode;
    contentClassName?: string;
  };

export const PageTemplate = ({
  children,
  contentClassName,
  className,
  title,
  as = 'main',
  ...headerProps
}: PageTemplateProps) => {
  const Root = as;
  return (
    <Root className={['page-template', className].filter(Boolean).join(' ')} data-testid="page-template">
      {title ? <PageHeader title={title} {...headerProps} /> : null}
      <div className={['page-template__content', contentClassName].filter(Boolean).join(' ')}>{children}</div>
    </Root>
  );
};
