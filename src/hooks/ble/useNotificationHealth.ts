import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { IBLEAdapter, StandardSensorField } from '../../services/ble';
import { withOptionalConnectionTimeout, OPTIONAL_CONNECTION_TASK_TIMEOUT_MS } from './optionalConnectionInitialization';
import { fields, labels, LinkHealth } from './linkHealth';

type Ref<T> = MutableRefObject<T>;
interface Options {
  adapterRef: Ref<IBLEAdapter | null>;
  session: Ref<number>;
  paused: Ref<boolean>;
  established: Ref<boolean>;
  queue: Ref<Promise<void>>;
  resume: (pause: boolean) => Promise<void>;
  connected: boolean;
  generation: number;
  blocked: boolean;
  health: LinkHealth;
}

// Give a silent stream time to recover on its own. If every field is absent,
// compare two source snapshots before interrupting any subscription.
export function useNotificationHealth({
  adapterRef, session, paused, established, queue, resume, connected, generation, blocked, health,
}: Options) {
  const [status, setStatus] = useState(health.status);
  const inhibit = useRef(blocked);
  useLayoutEffect(() => { inhibit.current = blocked; }, [blocked]);
  useLayoutEffect(() => {
    health.listener = setStatus;
    return () => { health.listener = undefined; };
  }, [health]);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    let busy = false;
    let resumeAttempts = 0;
    let next = Date.now() + 5000;
    let snapshot: string | null = null;
    const attempts = new Map<StandardSensorField, number>();
    const available = () => active && established.current && session.current === generation &&
      !inhibit.current && !document.hidden;
    const visible = () => {
      next = Date.now() + 5000;
      snapshot = null;
      if (!document.hidden) resumeAttempts = 0;
    };
    const check = async () => {
      const adapter = adapterRef.current;
      if (!available() || !adapter || busy) return;
      const now = Date.now();
      if (paused.current) {
        if (!health.resumeFailed || now < next || resumeAttempts >= 2) return;
        busy = true;
        next = now + 7000;
        resumeAttempts++;
        health.update({ action: '計測データの受信を再開しています。' });
        try {
          await resume(false);
          if (available()) health.update({ action: '' });
        } catch {
          if (available()) health.update({ action: '受信を再開できません。接続を確認してください。' });
        } finally { busy = false; }
        return;
      }
      resumeAttempts = 0;
      const missing = health.stale(now);
      for (const field of fields) if (!missing.includes(field)) attempts.delete(field);
      if (missing.join() !== health.status.missing.join()) {
        health.update({ missing, action: '' });
        if (missing.length) health.record(missing.map(f => labels[f]).join('・') + 'の受信停止', '', 'stale');
      }
      if (!missing.length) { snapshot = null; return; }
      if (now < next || !adapter.repairField || adapter.getConnectionState() !== 'connected') return;
      const targets = missing.filter(f => (attempts.get(f) ?? 0) < 2);
      if (!targets.length) {
        if (!health.status.action.includes('選び直し')) {
          health.update({ action: '本体の状態を確認し、必要に応じて接続を選び直してください。' });
        }
        return;
      }
      busy = true;
      next = now + 5000;
      try {
        if (missing.length === fields.length) {
          const source = await withOptionalConnectionTimeout(
            adapter.getSampleMetadataStatus(), OPTIONAL_CONNECTION_TASK_TIMEOUT_MS, 'Sample Metadata',
          ).catch(() => null);
          if (!available() || paused.current || health.stale(Date.now()).length !== fields.length) return;
          if (source) {
            const key = source.sequence + '/' + source.esp32TimestampMs;
            const previous = snapshot;
            snapshot = key;
            if (previous === null || previous === key) {
              health.update({ action: previous === null ? '本体の計測状態を確認しています。' :
                '本体の計測値が更新されていません。計測モードとセンサーを確認してください。' });
              if (previous === key) next = Date.now() + 15000;
              return;
            }
          }
        } else snapshot = null;
        const repair = async () => {
          for (const field of targets) {
            const current = () => available() && !paused.current &&
              adapter.getConnectionState() === 'connected' && health.stale(Date.now()).includes(field);
            if (!current()) continue;
            attempts.set(field, (attempts.get(field) ?? 0) + 1);
            health.update({ action: labels[field] + 'の受信を再開しています。' });
            health.record(labels[field] + 'の通知を再設定');
            try { await adapter.repairField?.(field, current); }
            catch { if (available()) health.record(labels[field] + 'の通知再設定に失敗'); }
          }
        };
        const operation = queue.current.then(repair, repair);
        queue.current = operation.catch(() => undefined);
        await operation;
        if (available()) health.update({ action: '' });
      } finally {
        busy = false;
        next = Math.max(next, Date.now() + 5000);
      }
    };
    const timer = window.setInterval(() => { void check(); }, 1000);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [adapterRef, connected, established, generation, health, paused, queue, resume, session]);
  return status;
}
