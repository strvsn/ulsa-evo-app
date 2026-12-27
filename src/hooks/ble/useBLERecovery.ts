import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const RETRY_DELAYS = [1000, 3000, 6000];
const WINDOW_MS = 30000;
type Attempt = (current: () => boolean) => Promise<boolean>;
type Campaign = {
  attempts: number;
  deadline: number;
  timer?: number;
  expiry?: number;
  waiting: boolean;
  running: boolean;
  generation: number;
  resume?: () => void;
};

const permissionError = (error: unknown) => (error instanceof Error || error instanceof DOMException) && (
  ['SecurityError', 'NotAllowedError'].includes(error.name) ||
  /permission denied|requires .*permission|権限|許可が必要/i.test(error.message)
);
const permissionMessage = '端末の設定でBLEの接続許可を確認してください。';

// Keep the same retry budget across flapping links until a fresh measurement arrives.
// The connection lifecycle owns transport cleanup, including late native responses.
export function useBLERecovery(blocked: boolean) {
  const active = useRef<Campaign | null>(null);
  const overdue = useRef(false);
  const inhibited = useRef(blocked);
  const mounted = useRef(false);
  const [notice, setNotice] = useState({ message: '', attempt: 0, retrying: false });
  const cancel = useCallback((message = '') => {
    const job = active.current;
    active.current = null;
    overdue.current = false;
    window.clearTimeout(job?.timer);
    window.clearTimeout(job?.expiry);
    setNotice({ message, attempt: 0, retrying: false });
  }, []);
  const expire = useCallback((job: Campaign) => {
    if (active.current !== job) return;
    if (!job.waiting) return cancel('自動再接続できませんでした。');
    // Other streams may be live. Let the existing notification watchdog repair
    // the wind subscription, without dropping the connection or restarting SD.
    cancel('再接続後も風速を受信できません。本体の状態を確認してください。');
    overdue.current = true;
  }, [cancel]);
  useLayoutEffect(() => {
    inhibited.current = blocked;
    if (blocked) cancel();
  }, [blocked, cancel]);
  useEffect(() => {
    mounted.current = true;
    const visibility = () => {
      const job = active.current;
      if (!job) return;
      if (Date.now() >= job.deadline) return expire(job);
      if (job.waiting) return;
      if (document.hidden) {
        // Invalidate an outstanding connect even if it resolves after returning
        // to the foreground. Its own cleanup must finish before another attempt.
        job.generation++;
        window.clearTimeout(job.timer);
      } else if (!job.running) job.resume?.();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', visibility);
      cancel();
    };
  }, [cancel, expire]);

  const schedule = useCallback((enabled: () => Promise<boolean>, attempt: Attempt) => {
    if (!mounted.current || inhibited.current) return;
    const job: Campaign = active.current ?? {
      attempts: 0, deadline: Date.now() + WINDOW_MS, waiting: false, running: false, generation: 0,
    };
    if (!active.current) {
      active.current = job;
      job.expiry = window.setTimeout(() => expire(job), WINDOW_MS);
    }
    overdue.current = false;
    job.waiting = false;
    const retry = () => {
      if (active.current !== job || job.waiting || job.running) return;
      if (job.attempts >= RETRY_DELAYS.length || Date.now() >= job.deadline) return expire(job);
      window.clearTimeout(job.timer);
      setNotice({ message: '同じ本体に再接続中（' + (job.attempts + 1) + '/' + RETRY_DELAYS.length + '）',
        attempt: job.attempts + 1, retrying: true });
      if (document.hidden) return;
      const generation = ++job.generation;
      const current = () => active.current === job && job.generation === generation &&
        !inhibited.current && !document.hidden && Date.now() < job.deadline;
      job.timer = window.setTimeout(async () => {
        if (!current()) return;
        job.running = true;
        let connected = false;
        try {
          const available = await enabled();
          if (!current()) return;
          if (!available) return cancel('端末のBLE設定と接続許可を確認してください。');
          job.attempts++;
          connected = await attempt(current);
        } catch (error) {
          if (current()) cancel(permissionError(error) ? permissionMessage : 'BLE接続を確認できませんでした。');
        } finally {
          job.running = false;
          if (!connected && active.current === job && !job.waiting && !document.hidden) job.resume?.();
        }
      }, RETRY_DELAYS[job.attempts]);
    };
    job.resume = retry;
    retry();
  }, [cancel, expire]);

  const waiting = useCallback(() => {
    const job = active.current;
    if (!job) return;
    job.waiting = true;
    job.resume = undefined;
    if (Date.now() >= job.deadline) return expire(job);
    setNotice({ message: '再接続しました。風速の計測データを待っています。', attempt: 0, retrying: false });
  }, [expire]);
  const measured = useCallback(() => {
    if (active.current || overdue.current) cancel();
  }, [cancel]);
  const stopIfDenied = useCallback((error: unknown) => {
    if (active.current && permissionError(error)) cancel(permissionMessage);
  }, [cancel]);
  return { schedule, cancel, waiting, measured, stopIfDenied, notice };
}
