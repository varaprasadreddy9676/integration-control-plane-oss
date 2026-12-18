import { useToast } from '@astryxdesign/core/Toast';
import { useMemo, useRef } from 'react';

type Body = string;

/**
 * Short messages after an action, on Astryx. Replaces Ant Design's `message` for migrated screens.
 * Successes and information fade out; errors stay until dismissed so they are not missed.
 */
export function useNotify() {
  const toast = useToast();
  const keyed = useRef(new Map<string, () => void>());
  return useMemo(
    () => ({
      /**
       * Same shape as the part of Ant Design's message API that export progress uses, so
       * `createExportProgress(notify.progress, 'Export CSV')` works. A new message with the same
       * key replaces the old one.
       */
      progress: {
        open: (config: { key: string; type: 'loading' | 'success' | 'error'; content: string; duration: number }) => {
          keyed.current.get(config.key)?.();
          const dismiss = toast({
            body: config.content,
            ...(config.type === 'error' ? { type: 'error' as const } : {}),
            ...(config.type === 'loading' ? { isAutoHide: false } : {}),
          });
          keyed.current.set(config.key, dismiss);
        },
      },
      success: (body: Body) => toast({ body }),
      info: (body: Body) => toast({ body }),
      warning: (body: Body) => toast({ body, isAutoHide: false }),
      error: (body: Body) => toast({ body, type: 'error' }),
    }),
    [toast]
  );
}
