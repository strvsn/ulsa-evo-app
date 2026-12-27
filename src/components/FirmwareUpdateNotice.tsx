import type { FirmwareUpdateNotices, FirmwareUpdateTarget, UpdateNotice } from '../services/updateNotices';
import { NativeControlButton } from './controls';
import './AppUpdateNotice.css';

interface FirmwareUpdateNoticeProps {
  notices: FirmwareUpdateNotices | null;
  onOpenUpdate?: () => void;
  showStatus?: boolean;
}

const targets: FirmwareUpdateTarget[] = ['esp32', 'stm32'];
const labels: Record<FirmwareUpdateTarget, string> = { esp32: 'ESP32', stm32: 'STM32（量産品向け）' };
const unknownStatus = (reason: UpdateNotice['unknownReason']) => {
  switch (reason) {
    case 'version': return '本体からバージョンを取得できません。';
    case 'target': return '公開版の対象製品か確認できません。';
    case 'catalog': return '公開ファームウェアの一覧を取得できません。';
    case 'update-path': return 'この接続で使える更新経路を確認できません。';
    default: return '公開版との対応状況を確認できません。';
  }
};
const formatVersion = (version: string | null, revision: number | undefined) =>
  version ? `v${version}${revision ? ` (r${revision})` : ''}` : '未取得';

export const FirmwareUpdateNotice = ({ notices, onOpenUpdate, showStatus = false }: FirmwareUpdateNoticeProps) => {
  if (!notices) return null;
  const available = targets.filter((target) => notices[target].state === 'available');
  if (showStatus) return <ul className="firmware-update-status" aria-label="本体の更新確認結果">
    {targets.map((target) => {
      const notice = notices[target];
      return <li key={target}>
        <strong>{labels[target]}</strong>{' '}
        {notice.state === 'available'
          ? `任意の更新 ${formatVersion(notice.installedVersion, notice.installedRevision)} → ${formatVersion(notice.availableVersion, notice.availableRevision)}`
          : notice.state === 'current' ? '更新不要' : unknownStatus(notice.unknownReason)}
      </li>;
    })}
  </ul>;
  if (!available.length) return null;
  return <aside className="app-update-notice" aria-label="本体の任意の更新">
    <span className="app-update-notice-copy" role="status"><strong>任意の更新</strong>{' '}
      {available.map((target) => `${labels[target]} ${formatVersion(notices[target].availableVersion, notices[target].availableRevision)}`).join('、')}
    </span>
    {onOpenUpdate && <NativeControlButton className="app-update-notice-action" controlSize="M44"
      onClick={onOpenUpdate}>FW更新を開く</NativeControlButton>}
  </aside>;
};
