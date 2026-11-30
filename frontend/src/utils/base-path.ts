/** Normalize a Vite base path for router and browser URLs. */
export const normalizeBasePath = (raw: string | undefined): string => {
  const path = (raw || '/').trim();
  const segments = path.replace(/^\/+|\/+$/g, '');
  return segments ? `/${segments}/` : '/';
};

/** Build an absolute same-origin URL under the configured Vite base path. */
export const withBasePath = (path: string, basePath: string): string =>
  `${normalizeBasePath(basePath)}${path.replace(/^\/+/, '')}`;
