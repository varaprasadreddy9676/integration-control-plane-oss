import { useToast } from '@astryxdesign/core/Toast';
import { useMemo } from 'react';

type Body = string;

/**
 * Short messages after an action, on Astryx. Replaces Ant Design's `message` for migrated screens.
 * Successes and information fade out; errors stay until dismissed so they are not missed.
 */
export function useNotify() {
  const toast = useToast();
  return useMemo(
    () => ({
      success: (body: Body) => toast({ body }),
      info: (body: Body) => toast({ body }),
      warning: (body: Body) => toast({ body, isAutoHide: false }),
      error: (body: Body) => toast({ body, type: 'error' }),
    }),
    [toast]
  );
}
