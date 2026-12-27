import { parseProductSerial } from '../../services/nfc/routing';
import { useSyncExternalStore } from 'react';
import type { DemoFirmwareIdentityExpectation } from '../../hooks/ble/types';
import type { Esp32OtaSession } from '../../services/ota/esp32OtaTransfer';
import { isEsp32UploadRejection, readEsp32OtaHttpStatus } from '../../services/ota/esp32OtaTransfer';

// The onboarding dialog and Settings can be mounted independently. A local
// component flag cannot protect a write after the drawer has been remounted.
type Receipt = {
  initial: boolean;
  expected: DemoFirmwareIdentityExpectation | null;
};
type Attempt = Receipt & {
  session?: Esp32OtaSession;
  deviceBusy?: boolean;
  phase: 'sending' | 'unknown' | 'rejected';
};

const key = 'ulsa.esp32.pending.v1';
const listeners = new Set<() => void>();

function readReceipt(): string | null | undefined {
  try { return sessionStorage.getItem(key); } catch { return undefined; }
}

// Only a confirmed absence releases the lock. Even a truncated receipt can
// represent an accepted write. Never use incomplete evidence to verify BLE.
function restore(saved: string | null | undefined): Attempt | null {
  if (saved === null) return null;
  const unknown: Attempt = { initial: false, expected: null, phase: 'unknown' };
  if (!saved) return unknown;
  try {
    const { initial, expected } = JSON.parse(saved);
    if (typeof initial !== 'boolean') return unknown;
    unknown.initial = initial;
    if (!expected || typeof expected.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(expected.version) ||
        !Number.isInteger(expected.revision) || expected.revision < 0 || expected.revision > 0xffffffff ||
        typeof expected.commit !== 'string' || !/^[0-9a-f]{40}$/.test(expected.commit) ||
        (expected.productSerial !== undefined && (typeof expected.productSerial !== 'string' || !parseProductSerial(expected.productSerial))) ||
        (expected.deviceId !== undefined && (typeof expected.deviceId !== 'string' || !expected.deviceId.trim())) ||
        (expected.nodeId !== undefined && (!Number.isInteger(expected.nodeId) || expected.nodeId < 0 || expected.nodeId > 255))) {
      return unknown;
    }
    const { version, revision, commit, productSerial, deviceId, nodeId } = expected;
    return { initial, expected: { version, revision, commit, productSerial, deviceId, nodeId }, phase: 'unknown' };
  } catch {
    return unknown;
  }
}

let owned = readReceipt();
let pending = restore(owned);

function publish(next: Attempt | null) {
  pending = next;
  listeners.forEach(listener => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const usePendingEsp32Transfer = () => useSyncExternalStore(subscribe, () => pending);

export function beginEsp32Transfer(receipt: Receipt, session: Esp32OtaSession) {
  if (pending) return null;
  const existing = readReceipt();
  if (existing !== null) {
    owned = existing;
    publish(restore(existing));
    return null;
  }
  try {
    // Save only known identity fields, never a session, token or binary.
    const safe = restore(JSON.stringify({ initial: receipt.initial, expected: receipt.expected }));
    if (!safe || typeof receipt.initial !== 'boolean' || (receipt.expected !== null && !safe.expected)) return null;
    const saved = JSON.stringify({ initial: safe.initial, expected: safe.expected });
    sessionStorage.setItem(key, saved);
    owned = readReceipt();
    if (owned !== saved) {
      publish(restore(owned));
      return null;
    }
  } catch {
    return null;
  }
  const attempt: Attempt = { ...receipt, session, phase: 'sending' };
  publish(attempt);
  return attempt;
}

export function finishEsp32Transfer(attempt: Attempt, result: 'resolved' | 'unknown' | 'rejected') {
  if (pending !== attempt) return false;
  // Progress checks never rewrite the original receipt. A late result must
  // not remove another transfer's evidence or unlock on failed deletion.
  if (result !== 'unknown') {
    const current = readReceipt();
    const unresolved = () => {
      if (attempt.phase === 'sending') publish({ ...attempt, phase: 'unknown' });
      return false;
    };
    if (current === undefined) return unresolved();
    if (current !== null && current !== owned) {
      owned = current;
      publish(restore(current));
      return false;
    }
    if (current !== null) {
      try { sessionStorage.removeItem(key); } catch { return unresolved(); }
      if (readReceipt() !== null) return unresolved();
    }
    owned = null;
  }
  publish(result === 'resolved' ? null : { ...attempt, phase: result });
  return true;
}

// A token-bound status read can prove an explicit abort. Missing responses,
// a different portal, 100% uploaded or an idle device cannot prove success.
export async function checkInterruptedTransfer(attempt: Attempt) {
  const { session } = attempt;
  if (!session || pending !== attempt || attempt.phase !== 'unknown') return 'unknown';
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 3000);
  try {
    const status = await readEsp32OtaHttpStatus(session, controller.signal);
    if (pending !== attempt || status.ssid !== session.ssid || status.purpose !== 'esp32_ota' ||
        status.sessionOrigin !== (session.sessionOrigin ?? 'ble') || status.initialSetup !== attempt.initial ||
        status.portalActive !== true) return 'unknown';
    if (status.updating === true) {
      publish({ ...attempt, deviceBusy: true });
      return 'busy';
    }
    if (status.updating === false && status.state === 'Portal Active' && isEsp32UploadRejection(status.error)) {
      return finishEsp32Transfer(attempt, 'rejected') ? 'aborted' : 'unknown';
    }
    if (status.updating === false && attempt.deviceBusy) publish({ ...attempt, deviceBusy: false });
  } catch {
    // The portal also disappears on a successful reboot. Require a new
    // physical confirmation before BLE, even after the portal disappears.
    if (pending === attempt && attempt.deviceBusy) publish({ ...attempt, deviceBusy: false });
  } finally {
    window.clearTimeout(timeout);
  }
  return 'unknown';
}
