import type { RuntimeAppInfo } from '../services/nativeAppInfo';
import type { UpdateNotice } from '../services/updateNotices';
import { useAppUpdateNotice } from '../hooks/useAppUpdateNotice';
import { NativeControlButton } from './controls';
import './AppUpdateNotice.css';

interface AppUpdateNoticeProps {
  runtimeInfo?: RuntimeAppInfo | null;
  showStatus?: boolean;
  defer?: boolean;
}

export function AppUpdateAction({ notice }: { notice: UpdateNotice }) {
  if (notice.actionUrl) {
    return <a className="app-update-notice-action" href={notice.actionUrl}
      target="_blank" rel="noopener noreferrer">
      {notice.state === 'published-in-jp' ? '日本のApp Storeで確認' : 'Google Playで確認'}
    </a>;
  }
  const confirmWebReload = () => {
    if (window.confirm('再読み込みすると本体との接続と計測が中断されます。記録を保存し、FW更新作業を終えたことを確認しましたか？')) {
      window.location.reload();
    }
  };
  return <NativeControlButton className="app-update-notice-action" controlSize="M44"
    onClick={confirmWebReload}>再読み込みして確認</NativeControlButton>;
}

export const AppUpdateMessage = ({ notice }: { notice: UpdateNotice }) => {
  if (notice.state === 'published-in-jp') {
    return `日本のApp Storeに新版 v${notice.availableVersion} が公開されています。ご利用地域での提供状況はApp Storeでご確認ください。`;
  }
  if (notice.actionUrl) return `Android版 v${notice.availableVersion} の配信状況をGoogle Playでご確認ください。`;
  return notice.installedVersion === notice.availableVersion
    ? 'Web版の新しい配信があります。' : `Web版 v${notice.availableVersion} が公開されています。`;
};

export const AppUpdateNotice = ({ runtimeInfo, showStatus = false, defer = false }: AppUpdateNoticeProps) => {
  const notice = useAppUpdateNotice(defer, runtimeInfo);
  if (defer) return showStatus ? <p className="ble-settings-note">記録や本体の更新が終わると更新案内を確認できます。</p> : null;
  if (!notice) return showStatus ? <p role="status">アプリの配信状況を確認中です。</p> : null;
  if (notice.state === 'unknown') {
    return showStatus ? <p role="status">アプリの配信状況を確認できません。</p> : null;
  }
  if (notice.state === 'current') {
    return showStatus ? <p role="status">アプリの更新は不要です。</p> : null;
  }
  return (
    <aside className="app-update-notice" role="status" aria-live="polite">
      <span className="app-update-notice-copy">
        <strong>任意の更新</strong>{' '}<span><AppUpdateMessage notice={notice} /></span>
      </span>
      <AppUpdateAction notice={notice} />
    </aside>
  );
};
