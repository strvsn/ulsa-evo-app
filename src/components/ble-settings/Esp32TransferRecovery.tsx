import { useEffect, useState } from 'react';
import { NativeControlButton } from '../controls';
import { FirmwareUpdateWizard } from './FirmwareUpdateWizard';
import { SectionCard } from './primitives';
import type { RecoveryView } from './useEsp32TransferRecovery';

// Both entry points replace the entire write UI until the result is resolved.
export const Esp32TransferRecovery = ({ view, initial, isOpen, onDismiss }: {
  view: RecoveryView; initial: boolean; isOpen: boolean; onDismiss: () => void;
}) => {
  const [open, setOpen] = useState(!view.initial);
  const [restarted, setRestarted] = useState(false);
  const [idle, setIdle] = useState(false);
  const blocked = !view.manualReset;
  useEffect(() => {
    if (blocked) {
      setRestarted(false);
      setIdle(false);
    }
  }, [blocked]);
  const dismiss = initial ? onDismiss : () => setOpen(false);
  return <>
    {!initial && <SectionCard title="ESP32 FW更新">
      <p className="ble-settings-note">{view.title}</p>
      <NativeControlButton controlSize="M44" onClick={() => setOpen(true)}>更新画面に戻る</NativeControlButton>
    </SectionCard>}
    <FirmwareUpdateWizard isOpen={initial ? isOpen : open} target="ESP32" stage="verification"
      title={view.title} description={view.description} error={view.error} busy={view.busy}
      connectionInstruction={view.title} onDismiss={dismiss}
      details={!view.busy && view.manualReset && <>
        {view.confirmRestart && <label className="initial-setup-hide-checkbox">
          <input type="checkbox" checked={restarted} onChange={event => setRestarted(event.currentTarget.checked)} />
          対象の本体が再起動したことを確認しました
        </label>}
        <details>
          <summary>結果を確認できないとき</summary>
          <p>更新中か分からない場合は、電源を切らずにサポートにご相談ください。</p>
          <label className="initial-setup-hide-checkbox">
            <input type="checkbox" checked={idle} onChange={event => setIdle(event.currentTarget.checked)} />
            {view.initial ? '対象の本体が緑点滅に戻り、更新が止まっていることを確認しました'
              : '対象の本体で計測が再開し、更新が止まっていることを確認しました'}
          </label>
          <NativeControlButton controlSize="M44" disabled={!idle} onClick={view.manualReset}>
            完了扱いにせず準備に戻る
          </NativeControlButton>
        </details>
      </>}
      primaryAction={view.primary ? { ...view.primary, disabled: view.confirmRestart && !restarted }
        : { label: '閉じる', run: dismiss }} secondaryAction={view.secondary} />
  </>;
};
