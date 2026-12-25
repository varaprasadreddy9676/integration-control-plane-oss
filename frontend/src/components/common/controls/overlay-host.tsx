import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';

/**
 * Where messages and confirm dialogs render. Both can be called from outside React, so they live in module
 * stores; the most recently mounted host draws them. A call made with no host on the page mounts its own.
 */
let hosts: readonly symbol[] = [];
let layers: Readonly<Record<string, ComponentType>> = {};
const listeners = new Set<() => void>();
const noHostListeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const setHosts = (next: readonly symbol[]) => {
  hosts = next;
  listeners.forEach((listener) => listener());
  if (next.length === 0) noHostListeners.forEach((listener) => listener());
};

/** Adds something every host draws. `onNoHost` runs when the last host leaves the page. */
export const registerOverlayLayer = (name: string, layer: ComponentType, onNoHost: () => void) => {
  layers = { ...layers, [name]: layer };
  noHostListeners.add(onNoHost);
};

export const OverlayHost = () => {
  const [id] = useState(() => Symbol('overlay-host'));
  const isActive = useSyncExternalStore(subscribe, () => hosts[hosts.length - 1] === id, () => false);
  useLayoutEffect(() => {
    setHosts([...hosts, id]);
    return () => setHosts(hosts.filter((host) => host !== id));
  }, [id]);
  if (!isActive) return null;
  return <>{Object.entries(layers).map(([name, Layer]) => <Layer key={name} />)}</>;
};

let hasFallbackRoot = false;

export const ensureOverlayHost = () => {
  if (hosts.length > 0 || hasFallbackRoot) return;
  hasFallbackRoot = true;
  const container = document.createElement('div');
  container.dataset.overlayHost = '';
  document.body.appendChild(container);
  createRoot(container).render(<OverlayHost />);
};
