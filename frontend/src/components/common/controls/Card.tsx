import type { ComponentPropsWithRef, CSSProperties, ReactNode } from 'react';
import './card.css';

export interface CardProps extends Omit<ComponentPropsWithRef<'div'>, 'title'> {
  title?: ReactNode;
  /** Shown at the end of the header. */
  extra?: ReactNode;
  size?: 'default' | 'small';
  variant?: 'outlined' | 'borderless';
  hoverable?: boolean;
  styles?: { body?: CSSProperties };
  /** Same as `styles.body`. */
  bodyStyle?: CSSProperties;
}

export const Card = ({
  title,
  extra,
  size = 'default',
  variant = 'outlined',
  hoverable = false,
  styles,
  bodyStyle,
  className,
  children,
  ...props
}: CardProps) => {
  const classes = [
    'ui-card',
    variant === 'outlined' && 'ui-card-bordered',
    size === 'small' && 'ui-card-small',
    hoverable && 'ui-card-hoverable',
    className,
  ];
  return (
    <div {...props} className={classes.filter(Boolean).join(' ')}>
      {title || extra ? (
        <div className="ui-card-head">
          <div className="ui-card-head-wrapper">
            {title ? <div className="ui-card-head-title">{title}</div> : null}
            {extra ? <div className="ui-card-extra">{extra}</div> : null}
          </div>
        </div>
      ) : null}
      <div className="ui-card-body" style={{ ...bodyStyle, ...styles?.body }}>
        {children}
      </div>
    </div>
  );
};
