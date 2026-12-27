import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronRight, Download, Cpu, Cable } from 'lucide-react';
import { AppUpdateAction, AppUpdateMessage } from '../../components/AppUpdateNotice';
import { NativeControlButton } from '../../components/controls';
import { useAppUpdateNotice } from '../../hooks/useAppUpdateNotice';
import type { UseBLEReturn } from '../../hooks/useBLE';
import type { FirmwareUpdateNotices } from '../../services/updateNotices';
import { limitedFeatures, unitBusy, type WiredUnit } from './featureUpdates';
import './update-dialog.css';

interface Props {
  firmwareNotices: FirmwareUpdateNotices | null;
  ble: UseBLEReturn;
  usb: WiredUnit;
  nfcAvailable: boolean;
  defer: boolean;
  onOpenUpdate: () => void;
}

function UpdateDialog({ dismiss, title, children }: {
  dismiss: () => void; title: string; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.focus();
    return () => dialog.close?.();
  }, []);
  return <dialog className="evo-update-dialog" ref={ref} aria-labelledby="evo-update-title"
    aria-modal="true" tabIndex={-1} onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header><Bell size={21} aria-hidden="true" /><h2 id="evo-update-title">{title}</h2></header>
    <div className="evo-update-body">{children}</div>
    <footer><NativeControlButton controlSize="M44" onClick={dismiss}>あとで</NativeControlButton></footer>
  </dialog>;
}

export function DashboardUpdateNotices({ firmwareNotices, ble, usb, nfcAvailable, defer, onOpenUpdate }: Props) {
  const [hidden, setHidden] = useState(() => document.hidden);
  const [seen, setSeen] = useState({ app: '', device: '' });
  const [reopened, setReopened] = useState('');
  const busy = defer || unitBusy(ble, usb);
  const release = useAppUpdateNotice(busy);
  useEffect(() => {
    const root = document.querySelector('ion-app');
    const changed = () => setHidden(document.hidden || !!root?.classList.contains('app-chart-fullscreen'));
    const observer = new MutationObserver(changed);
    if (root) observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    changed();
    document.addEventListener('visibilitychange', changed);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', changed);
    };
  }, []);

  const app = release?.state === 'available' || release?.state === 'published-in-jp' ? release : null;
  const issues = limitedFeatures(ble, usb, nfcAvailable);
  const available = !usb.active && ble.connectionState === 'connected' && firmwareNotices
    ? (['esp32', 'stm32'] as const).flatMap(chip => {
      const notice = firmwareNotices[chip];
      if (notice.state !== 'available') return [];
      const revision = notice.availableRevision ? ` (r${notice.availableRevision})` : '';
      return [`${chip.toUpperCase()} v${notice.availableVersion}${revision}`];
    }) : [];
  const idle = !usb.active && ble.connectionState === 'disconnected';
  const usbUpdate = idle && usb.supported && usb.updateRequired;
  const noData = idle && usb.noMeasurement && !usbUpdate;
  // One device prompt per connection. Late catalog results enrich the same prompt.
  const deviceKey = usbUpdate ? usb.deviceId : noData ? 'timeout'
    : issues.length || available.length ? 'ble-' + ble.connectionSession : '';
  const appKey = app ? [app.state, app.availableVersion, app.releaseId].join('/') : '';
  const key = appKey + '|' + deviceKey;
  const auto = (appKey && seen.app !== appKey) || (deviceKey && seen.device !== deviceKey);
  const shown = Boolean(auto || reopened === key);
  const dismiss = () => {
    setSeen(current => ({ app: appKey || current.app, device: deviceKey || current.device }));
    setReopened('');
  };
  if (busy || hidden || (!app && !deviceKey)) return null;
  const openFirmware = () => { dismiss(); onOpenUpdate(); };
  const title = usbUpdate ? 'USB計測には本体の更新が必要です'
    : app && deviceKey ? '更新のお知らせ' : app ? 'EVO APPを更新してください'
    : noData ? 'USBの計測データを受信できません' : issues.length ? '本体の更新が必要な機能' : '本体の更新があります';
  return <>
    <NativeControlButton className="evo-update-button" controlSize="M44" aria-haspopup="dialog"
      onClick={() => setReopened(key)}>
      <Bell size={17} aria-hidden="true" />
      {usbUpdate ? 'USB計測に必要な更新' : noData && !app ? 'USB接続の確認' : '更新のお知らせ'}
      <ChevronRight size={17} aria-hidden="true" />
    </NativeControlButton>
    {shown && <UpdateDialog title={title} dismiss={dismiss}>
      {usbUpdate && <section>
        <h3><Cable size={18} aria-hidden="true" />ESP32ファームウェア</h3>
        <p>現在の出力では記録の抜けを確認できないため、USB接続を終了しました。USB計測に対応した版に更新してください。</p>
        <p>BLE対応機は更新前でもBLEで計測できます。</p>
        <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
          onClick={openFirmware}>FW更新を開く</NativeControlButton>
      </section>}
      {app && <section>
        <h3><Download size={18} aria-hidden="true" />EVO APP {app.installedVersion && `v${app.installedVersion}`}</h3>
        <p><AppUpdateMessage notice={app} /></p>
        <AppUpdateAction notice={app} />
      </section>}
      {noData && <section>
        <h3><Cable size={18} aria-hidden="true" />USB接続</h3>
        <p>通常計測モード、データ通信対応のケーブル、接続先を確認してください。対応する出力がない場合はESP32の更新が必要です。</p>
        <p>本体のバージョンは確認できていません。</p>
      </section>}
      {(issues.length > 0 || available.length > 0) && <section>
        <h3><Cpu size={18} aria-hidden="true" />本体のファームウェア</h3>
        {issues.length > 0 && <>
          <p>通常の計測は続けられます。以下の機能には、それぞれ対応版が必要です。</p>
          <ul>{issues.map(issue => <li key={issue.title}>
            <div><strong>{issue.title}</strong><span>{issue.chip}</span></div>
            {issue.detail && <p>{issue.detail}</p>}
          </li>)}</ul>
        </>}
        {available.length > 0 && <p role="status">配信中の更新 {available.join('、')}</p>}
        {usb.active
          ? <p>本体を更新する場合は、記録を停止してUSB接続を終了してから「FW更新」を開いてください。</p>
          : <>
            {issues.length > 0 && !available.length && <p>対応版の配信状況は「FW更新」でご確認ください。</p>}
            <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
              onClick={openFirmware}>FW更新を開く</NativeControlButton>
          </>}
      </section>}
    </UpdateDialog>}
  </>;
}
