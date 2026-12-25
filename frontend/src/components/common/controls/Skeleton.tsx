import type { ComponentPropsWithRef, CSSProperties } from 'react';
import './skeleton.css';

const classNames = (...names: (string | undefined | false)[]) => names.filter(Boolean).join(' ');

export interface SkeletonProps {
  /** Moving shimmer; without it the blocks are still. */
  active?: boolean;
  /** Adds a round picture placeholder before the text. */
  avatar?: boolean;
  title?: { width?: CSSProperties['width'] };
  paragraph?: { rows?: number };
}

const TextSkeleton = ({ active = false, avatar = false, title, paragraph }: SkeletonProps) => {
  const rows = paragraph?.rows ?? (avatar ? 2 : 3);
  const titleWidth = title?.width ?? (avatar ? '50%' : '38%');
  return (
    <div
      aria-hidden="true"
      className={classNames('ui-skeleton', active && 'ui-skeleton-active', avatar && 'ui-skeleton-with-avatar')}
    >
      {avatar ? <span className="ui-skeleton-block ui-skeleton-avatar" /> : null}
      <div className="ui-skeleton-content">
        <div className="ui-skeleton-block ui-skeleton-title" style={{ width: titleWidth }} />
        <div className="ui-skeleton-paragraph">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="ui-skeleton-block ui-skeleton-line" />
          ))}
        </div>
      </div>
    </div>
  );
};

export interface SkeletonShapeProps extends Omit<ComponentPropsWithRef<'span'>, 'children'> {
  active?: boolean;
}

export interface SkeletonControlProps extends SkeletonShapeProps {
  size?: 'small' | 'default' | 'large';
  /** Fill the width of the container. */
  block?: boolean;
}

const control = (shape: 'input' | 'button') => {
  const ControlSkeleton = ({ active = false, size = 'default', block = false, className, ...props }: SkeletonControlProps) => (
    <span
      aria-hidden="true"
      {...props}
      className={classNames(
        'ui-skeleton-block',
        `ui-skeleton-${shape}`,
        `ui-skeleton-${size}`,
        block && 'ui-skeleton-full',
        active && 'ui-skeleton-active',
        className
      )}
    />
  );
  return ControlSkeleton;
};

const ImageSkeleton = ({ active = false, className, ...props }: SkeletonShapeProps) => (
  <span
    aria-hidden="true"
    {...props}
    className={classNames('ui-skeleton-block', 'ui-skeleton-image', active && 'ui-skeleton-active', className)}
  >
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4 18 5-5 3 3 4-5 5 6" />
    </svg>
  </span>
);

export const Skeleton = Object.assign(TextSkeleton, {
  Input: control('input'),
  Button: control('button'),
  Image: ImageSkeleton,
});
