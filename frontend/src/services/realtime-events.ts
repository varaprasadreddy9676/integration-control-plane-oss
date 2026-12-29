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
