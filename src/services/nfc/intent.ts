import { parseRoutingId } from './routing';

type Listener = (routingId: string) => void;
const listeners = new Set<Listener>();
let pendingRoutingId: string | null = null;

/** Kept in memory only until Dashboard receives it; never a background BLE action. */
export const publishNfcRoutingIntent = (value: string): void => {
  const routingId = parseRoutingId(value);
  if (!routingId) return;
  pendingRoutingId = routingId;
  listeners.forEach((listener) => listener(routingId));
};

export const subscribeNfcRoutingIntent = (listener: Listener): (() => void) => {
  listeners.add(listener);
  if (pendingRoutingId) listener(pendingRoutingId);
  return () => listeners.delete(listener);
};

export const clearNfcRoutingIntent = (routingId: string): void => {
  if (pendingRoutingId === routingId) pendingRoutingId = null;
};
