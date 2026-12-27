import type { BLECapabilitiesStatus } from '../../types/ble';
import { MIN_BROWSER_LOG_INTERVAL_MS } from './logRecordingPreferences';

export type WindNotifyLimit = Pick<BLECapabilitiesStatus,
  'protocolVersion' | 'windNotifications' | 'maxMeasurementNotifyHz'>;

// A valid limit on this connection already bounds the rate of real samples.
// Callbacks may be batched by the OS. Their millisecond timestamps are not IDs.
export function canKeepEveryWindSample(caps?: WindNotifyLimit | null): boolean {
  return caps?.protocolVersion === 1 && caps.windNotifications === true &&
    Number.isInteger(caps.maxMeasurementNotifyHz) && caps.maxMeasurementNotifyHz > 0 &&
    caps.maxMeasurementNotifyHz <= 1000 / MIN_BROWSER_LOG_INTERVAL_MS;
}

/** Return the next deadline if the notification is accepted, null if filtered. */
export function nextBrowserLogDeadline(
  sampleAt: number, due: number, intervalMs: number, withinRateLimit: boolean,
): number | null {
  const fastest = intervalMs === MIN_BROWSER_LOG_INTERVAL_MS;
  if (fastest && withinRateLimit) return sampleAt + intervalMs;

  // Unknown or faster firmware retains the existing half-period guard.
  // An exact midpoint belongs to the earlier tick, so 20 Hz stays decimated.
  // Slower user-selected intervals retain their exact lower boundary.
  const earlyMs = fastest ? intervalMs / 2 - 1 : 0;
  if (sampleAt < due - earlyMs) return null;
  const lateMs = sampleAt - due;
  const missed = lateMs >= intervalMs ? Math.floor((lateMs + earlyMs) / intervalMs) : 0;
  return due + (missed + 1) * intervalMs;
}
