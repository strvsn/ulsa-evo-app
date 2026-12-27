import { useEffect, useRef, useState } from 'react';
import { getRuntimeAppInfo, type RuntimeAppInfo } from '../services/nativeAppInfo';
import { checkAppUpdate, type UpdateNotice } from '../services/updateNotices';

// Check at launch, when back online and on foregrounding a long-lived page.
// A stale completion (including native bundle lookup) cannot update a new view.
export function useAppUpdateNotice(defer: boolean, runtimeInfo?: RuntimeAppInfo | null) {
  const [notice, setNotice] = useState<UpdateNotice | null>(null);
  const last = useRef<{ at: number; info?: RuntimeAppInfo; state: UpdateNotice['state'] } | null>(null);
  useEffect(() => {
    if (defer || runtimeInfo === null) return;
    let active: AbortController | undefined;
    let timer: number | undefined;
    const check = (online = false) => {
      if (document.hidden || active) return;
      const saved = last.current;
      if (saved && saved.info === runtimeInfo && !online &&
          Date.now() - saved.at < (saved.state === 'unknown' ? 30_000 : 30 * 60_000)) return;
      const controller = new AbortController();
      active = controller;
      const finish = (result: UpdateNotice) => {
        if (controller !== active) return;
        window.clearTimeout(timer);
        active = undefined;
        last.current = { at: Date.now(), info: runtimeInfo, state: result.state };
        setNotice(result);
      };
      const failed = () => finish({ state: 'unknown', installedVersion: null, availableVersion: null });
      if (saved?.info !== runtimeInfo) setNotice(null);
      timer = window.setTimeout(() => { controller.abort(); failed(); }, 6000);
      void (runtimeInfo ? Promise.resolve(runtimeInfo) : getRuntimeAppInfo())
        .then(info => {
          if (controller === active) return checkAppUpdate(info, controller.signal).then(finish);
        })
        .catch(failed);
    };
    const resume = () => check();
    const online = () => check(true);
    check();
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [defer, runtimeInfo]);
  return defer || runtimeInfo === null ? null : notice;
}
