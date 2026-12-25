import { memo, useEffect, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

/** Runs `done` once the element's running animations end; at once when there are none. */
const afterAnimations = (element: Element | null, done: () => void) => {
  const running = element?.getAnimations?.() ?? [];
  if (running.length === 0) {
    done();
    return undefined;
  }
  let isCancelled = false;
  void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
    if (!isCancelled) done();
  });
  return () => {
    isCancelled = true;
  };
};

interface OverlayPresenceOptions {
  isOpen: boolean;
  /** Drop the content, and any state in it, once the overlay has closed. */
  destroyOnClose: boolean;
  elementRef: RefObject<Element | null>;
  /** Called after the overlay has finished opening or closing. */
  onSettled?: (isOpen: boolean) => void;
}

/**
 * When an overlay and its content are in the page. Nothing renders before the first opening. The content
 * joins just after the native dialog is shown, because an `autoFocus` field cannot take focus before that.
 */
export const useOverlayPresence = ({ isOpen, destroyOnClose, elementRef, onSettled }: OverlayPresenceOptions) => {
  const [hasOpened, setHasOpened] = useState(isOpen);
  const [hasContent, setHasContent] = useState(false);
  if (isOpen && !hasOpened) setHasOpened(true);

  useEffect(() => {
    if (!hasOpened) return undefined;
    if (isOpen) setHasContent(true);
    return afterAnimations(elementRef.current, () => {
      if (!isOpen && destroyOnClose) setHasContent(false);
      onSettled?.(isOpen);
    });
    // Only a change of open state settles; new callbacks on a re-render must not report again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, hasOpened]);

  return { hasOpened, hasContent };
};

/** Keeps the last open content on screen while an overlay fades out, although its caller has cleared the data. */
export const FrozenWhenClosed = memo(
  ({ children }: { isOpen: boolean; children: ReactNode }) => <>{children}</>,
  (_previous, next) => !next.isOpen
);
FrozenWhenClosed.displayName = 'FrozenWhenClosed';
