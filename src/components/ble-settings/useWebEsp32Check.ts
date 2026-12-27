import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isAndroidWebBrowser, readLocalNetworkAccessPermissionState } from '../../services/ble/platformDetector';
import { InitialClaimInputError, InitialClaimExpiredError, claimInitialDemoSession } from '../../services/ota/initialDemoOta';
import { readEsp32OtaHttpStatus, type Esp32OtaSession } from '../../services/ota/esp32OtaTransfer';
import { initialClaimHttpStatus } from './initialDemoSessionClaim';
import { isPortalStatusReadyForSession, wait, type CachedFirmware } from './otaPanelHelpers';

const denied = 'ローカルネットワークへのアクセスが拒否されました。ブラウザのサイト設定で許可してください。変更できない場合は管理者にご確認ください。';
const unreachable = (timedOut = false) => {
  const reason = timedOut ? '制限時間内に本体の応答を確認できませんでした。' : '本体からの応答を確認できません。';
  const help = isAndroidWebBrowser()
    ? '接続済みなら「設定 → アプリ → Chrome → 権限 → 付近のデバイス」も確認してください。'
    : '接続済みならブラウザのサイト設定でローカルネットワークの許可を確認してください。';
  return reason + '更新用Wi-Fiに接続してください。' + help;
};
const invalid = '本体の更新準備が無効か、接続先が異なります。更新用Wi-Fiと本体の更新モードを確認してください。';
const expired = '通信確認の有効期限が切れました。更新モードを確認して、再度通信を確認してください。';

const protocolError = (reason: unknown): string | null => {
  if (reason instanceof InitialClaimExpiredError || reason instanceof InitialClaimInputError) return reason.message;
  switch (initialClaimHttpStatus(reason)) {
    case 400:
      return '本体が初回セットアップの要求を受け付けませんでした。更新データを取得し直してください。';
    case 404:
      return '初回セットアップの受付が見つかりません。Wi-Fiが「ULSA-EVO-INITIAL」なら、本体のファームウェアが非対応の可能性があります。';
    case 409:
      return '本体はすでに別の初回セットアップを受け付けています。先に使っていた画面で進めてください。';
  }
  if (reason instanceof SyntaxError || (reason instanceof Error && /HTTP |session応答/.test(reason.message))) {
    return invalid;
  }
  return null;
};

type Options = {
  active: boolean;
  initial: boolean;
  nonce: string;
  session: Esp32OtaSession | null;
  firmware: CachedFirmware | null;
  release: string | null;
};
type Verified = { session: Esp32OtaSession; deadline: number; key: string };

// Only an explicit user action may open a local HTTP connection. The BLE
// session can change while Wi-Fi settings or the permission sheet is open.
export function useWebEsp32Check({ active, initial, nonce, session, firmware, release }: Options) {
  const key = JSON.stringify([active, release, firmware?.releaseId, firmware?.identity?.sha256, initial, initial ? nonce : session?.token,
    session?.ssid, session?.ip, session?.sessionOrigin]);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verified, setVerified] = useState<Verified | null>(null);
  const reset = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setError('');
    setVerified(null);
  }, []);
  useLayoutEffect(() => {
    reset();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [key, reset]);
  useLayoutEffect(() => {
    if (!verified) return;
    const invalidate = () => {
      if (Date.now() < verified.deadline) return;
      setVerified(null);
      setError(expired);
    };
    const timer = window.setTimeout(invalidate, Math.max(0, verified.deadline - Date.now()));
    document.addEventListener('visibilitychange', invalidate);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [verified]);

  const check = async () => {
    if (!active || pending.current || !firmware || firmware.releaseId !== release) return;
    const controller = new AbortController();
    const current = () => pending.current === controller;
    pending.current = controller;
    setVerified(null);
    setError('');
    setBusy(true);
    const timeout = () => {
      if (!current()) return;
      reset();
      setError(unreachable(true));
    };
    let timer = window.setTimeout(timeout, 30000);
    try {
      const permission = await readLocalNetworkAccessPermissionState();
      if (!current()) return;
      if (permission === 'denied') { setError(denied); return; }
      if (permission === 'granted') {
        window.clearTimeout(timer);
        timer = window.setTimeout(timeout, 5000);
      }
      const start = Date.now();
      const claim = initial && firmware.identity
        ? await claimInitialDemoSession(firmware.identity, nonce, controller.signal) : null;
      const target = initial ? claim : session;
      if (!current()) return;
      if (!target) { setError(invalid); return; }
      if (claim && Date.now() >= start + claim.remainingSeconds * 1000) { setError(expired); return; }
      // The claim just succeeded. Retry only its read-only status GET once, inside
      // the same timeout and session. Never repeat a POST or retry a protocol error.
      let status;
      try {
        status = await readEsp32OtaHttpStatus(target, controller.signal);
      } catch (reason) {
        if (!claim || !current() || !(reason instanceof TypeError)) throw reason;
        await wait(350);
        if (!current()) return;
        const retryPermission = await readLocalNetworkAccessPermissionState();
        if (!current()) return;
        if (retryPermission === 'denied') { setError(denied); return; }
        if (Date.now() >= start + claim.remainingSeconds * 1000) { setError(expired); return; }
        status = await readEsp32OtaHttpStatus(target, controller.signal);
      }
      if (!current()) return;
      // Legacy Demo may omit newer metadata. Never accept a conflicting value.
      if (status?.remainingSeconds === 0) { setError(expired); return; }
      if (!status ||
          !isPortalStatusReadyForSession(status, target)) {
        setError(invalid);
        return;
      }
      const seconds = Math.min(status.remainingSeconds === undefined ? 60 : status.remainingSeconds,
        claim?.remainingSeconds ?? 3600);
      const deadline = start + seconds * 1000;
      if (!Number.isFinite(deadline) || deadline <= Date.now()) { setError(expired); return; }
      const verifiedSession = claim ? { ...target, nodeId: status.nodeId ?? target.nodeId } : target;
      setVerified({ key, session: verifiedSession, deadline });
    } catch (reason) {
      if (!current()) return;
      const problem = protocolError(reason);
      if (problem) {
        setError(problem);
      } else {
        const permission = await readLocalNetworkAccessPermissionState();
        if (current()) setError(permission === 'denied' ? denied : unreachable());
      }
    } finally {
      window.clearTimeout(timer);
      if (current()) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  const ready = verified?.key === key && verified.deadline > Date.now();
  return { check, reset, error, busy, ready, session: ready ? verified.session : null,
    valid: () => verified?.key === key && verified.deadline > Date.now() };
}
