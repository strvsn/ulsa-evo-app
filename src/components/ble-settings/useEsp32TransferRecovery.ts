import { useRef, useState } from 'react';
import type { DemoFirmwareIdentityExpectation } from '../../hooks/ble/types';
import { checkInterruptedTransfer, finishEsp32Transfer, usePendingEsp32Transfer } from './esp32TransferGuard';
import { installedDemoVerificationError } from './firmwareUpdateError';

export interface RecoveryView {
  initial: boolean;
  title: string;
  description: string;
  error?: string;
  busy: boolean;
  confirmRestart?: boolean;
  manualReset?: () => void;
  primary?: { label: string; run: () => void };
  secondary?: { label: string; run: () => void };
}

type Options = {
  web: boolean;
  verify?: (expected: DemoFirmwareIdentityExpectation) => Promise<void>;
  reset: () => void;
  complete: () => void;
};

export function useEsp32TransferRecovery({ web, verify, reset, complete }: Options): RecoveryView | null {
  const attempt = usePendingEsp32Transfer();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ attempt: typeof attempt; text: string }>();
  if (!attempt) return null;
  if (attempt.phase === 'sending') {
    return { initial: attempt.initial, title: '転送中です', description: '本体の電源を切らずにお待ちください。', busy: true };
  }
  if (attempt.phase === 'rejected') {
    return {
      initial: attempt.initial,
      title: '更新が中断されました',
      description: '本体から転送失敗の応答がありました。更新の準備からやり直してください。',
      busy: false,
      primary: { label: '準備に戻る', run: () => {
        reset();
        finishEsp32Transfer(attempt, 'resolved');
      } },
    };
  }

  const check = async (mode: 'wifi' | 'ble') => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      if (mode === 'wifi') {
        const state = await checkInterruptedTransfer(attempt);
        if (state === 'aborted') return;
        setFeedback({ attempt, text: state === 'busy'
          ? '本体は更新中です。電源を切らずにお待ちください。'
          : ble ? '更新用Wi-Fiで結果を確認できません。再起動後はBLEで確認してください。'
            : '応答がありません。再起動後に本体に接続し、設定の「FW更新」でバージョンをご確認ください。' });
      } else if (!attempt.deviceBusy && attempt.expected && verify) {
        // Must run directly in the click handler for Web Bluetooth.
        await verify(attempt.expected);
        if (finishEsp32Transfer(attempt, 'resolved')) complete();
      }
    } catch (error) {
      setFeedback({ attempt, text: installedDemoVerificationError(error, web) });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const ble = verify && attempt.expected
    ? { label: web ? '本体を選んで確認' : 'BLEで確認', run: () => { void check('ble'); } }
    : undefined;
  const wifi = attempt.session
    ? { label: 'Wi-Fiで状態を確認', run: () => { void check('wifi'); } } : undefined;
  if (attempt.deviceBusy) {
    return {
      initial: attempt.initial, busy, title: '本体は更新中です',
      description: '電源を切らずにお待ちください。しばらくしてから状態を再確認してください。',
      primary: wifi,
    };
  }
  return {
    initial: attempt.initial,
    confirmRestart: !!ble && !attempt.expected?.productSerial && !attempt.expected?.deviceId,
    manualReset: () => {
      if (running.current) return;
      if (finishEsp32Transfer(attempt, 'resolved')) reset();
    },
    title: busy ? '更新結果を確認しています' : '更新結果は未確認です',
    description: '応答が途切れました。電源を切らず、再送はしないでください。' +
      (ble ? '本体の再起動後にBLEで確認できます。' : wifi ? '更新用Wi-Fiで本体の状態を確認してください。'
        : '計測画面から本体に接続し、設定の「FW更新」でバージョンをご確認ください。'),
    busy,
    error: feedback?.attempt === attempt ? feedback.text : undefined,
    primary: ble ?? wifi,
    secondary: ble && wifi,
  };
}
