import { useEffect, useState } from 'react';
import type { BrowserLogStatus } from '../../services/browserLog';
import { watchShell, type ShellState } from '../../services/offlineShell';
import { NativeControlButton } from '../controls';
import { formatLogInterval, formatStorageMB } from './formatters';
import { InfoGrid } from './primitives';

type Props = {
  status: BrowserLogStatus; interval: number; cardInterval?: number; cardFree?: number;
  clock: string; openTime: () => void; openInfo: () => void;
};
export function RecordingChecklist({ status, interval, cardInterval, cardFree, clock, openTime, openInfo }: Props) {
  const [open, setOpen] = useState(false);
  const [shell, setShell] = useState<ShellState>();
  useEffect(() => { if (open) return watchShell(setShell); }, [open]);
  const mode = status.selectedMode ?? 'none';
  const app = mode === 'browser' || mode === 'dual';
  const card = mode === 'card' || mode === 'dual';
  return <details className="ble-settings-advanced" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>記録前の確認</summary>
    {open && <>
      <InfoGrid rows={[
        { label: '保存先', value: { none: '未選択', browser: 'アプリ', card: 'カード', dual: 'アプリとカード' }[mode] },
        ...(app ? [
          { label: 'アプリの間隔', value: formatLogInterval(interval) },
          { label: '書込み可能', value: status.originRemainingBytes === null ? '端末容量不明' :
            '約 ' + (status.effectiveWritableBytes / 1048576).toFixed(1) + ' MiB' },
        ] : []),
        ...(card ? [
          { label: 'カードの間隔', value: cardInterval ? formatLogInterval(cardInterval) : '未確認' },
          { label: 'カードの空き', value: cardFree === undefined ? '未確認' : formatStorageMB(cardFree) },
        ] : []),
        { label: '本体時計', value: clock },
        ...(shell ? [{ label: 'オフライン起動', value: shell }] : []),
      ]} />
      {mode === 'none' && <p>計測画面で保存先を選んでください。</p>}
      <NativeControlButton controlSize="C36" controlVariant="secondary" onClick={openTime}>時刻を確認</NativeControlButton>
      {shell && <NativeControlButton controlSize="C36" controlVariant="secondary" onClick={openInfo}>起動状況を確認</NativeControlButton>}
    </>}
  </details>;
}
