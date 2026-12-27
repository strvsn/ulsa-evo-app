import { Capacitor } from '@capacitor/core';

export type ShellState = '未準備' | '準備中' | '利用可能' | '更新待ち' | '準備に失敗しました' | '状態を確認できません';
let failed = false;
export function offlineFailure() {
  failed = true;
  window.dispatchEvent(new Event('evo-shell-error'));
}

export async function checkShell(reg: ServiceWorkerRegistration | undefined): Promise<ShellState> {
  if (!reg?.active) return reg?.installing ? '準備中' : failed ? '準備に失敗しました' : '未準備';
  const channel = new MessageChannel();
  return new Promise(resolve => {
    const finish = (state: ShellState) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(state);
    };
    const timer = setTimeout(() => finish('状態を確認できません'), 2500);
    channel.port1.onmessage = ({ data }) => finish(data?.ready === true
      ? reg.waiting ? '更新待ち' : '利用可能' : '未準備');
    try {
      reg.active!.postMessage({ type: 'EVO_SHELL_CHECK' }, [channel.port2]);
    } catch { finish('状態を確認できません'); }
  });
}

export function watchShell(show: (state: ShellState) => void) {
  if (Capacitor.isNativePlatform()) return;
  if (!navigator.serviceWorker) { show('未準備'); return; }
  let generation = 0;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const refresh = async () => {
    const id = ++generation;
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (id !== generation) return;
      registration?.addEventListener('updatefound', refresh, options);
      registration?.installing?.addEventListener('statechange', refresh, options);
      const state = await checkShell(registration);
      if (id === generation) show(state);
    } catch { if (id === generation) show('状態を確認できません'); }
  };
  window.addEventListener('evo-shell-error', refresh, options);
  window.addEventListener('evo-shell-registered', refresh, options);
  navigator.serviceWorker.addEventListener('controllerchange', refresh, options);
  void refresh();
  return () => { generation++; listeners.abort(); };
}
