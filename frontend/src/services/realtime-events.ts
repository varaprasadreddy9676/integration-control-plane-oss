export interface RealtimeEvent {
  view: string;
  collection?: string | null;
  connected: boolean;
}

const listeners = new Set<(event: RealtimeEvent) => void>();
let connected = false;

export const isRealtimeConnected = () => connected;

export function publishRealtimeEvent(event: RealtimeEvent) {
  connected = event.connected;
  listeners.forEach((listener) => listener(event));
}

export function subscribeRealtimeEvents(listener: (event: RealtimeEvent) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function waitForRealtimeConnection() {
  if (connected) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = subscribeRealtimeEvents((event) => {
      if (!event.connected) return;
      unsubscribe();
      resolve();
    });
  });
}
