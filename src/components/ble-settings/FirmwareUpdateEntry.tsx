import { compareAppVersions } from '../../services/updateNotices';
import { useContext, type ReactNode } from 'react';
import { IonSelect, IonSelectOption } from '@ionic/react';
import { CloudUpload, RefreshCw } from 'lucide-react';
import { NativeControlButton } from '../controls';
import { SectionCard } from './primitives';
import type { FirmwareReleaseNotes } from '../../services/ota/firmwareReleaseCatalog';
import './styles/firmware-update-wizard.css';

import { FirmwareStatusContext } from './firmwareStatusContext';

const formatPublishedDate = (value: string | undefined): string | null => {
  if (!value || Number.isNaN(Date.parse(value))) return null;
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo',
  }).format(new Date(value));
};

const ReleasePublishedDate = ({ value }: { value: string | undefined }) => {
  const date = formatPublishedDate(value);
  return <p className="firmware-release-date">公開日：{date
    ? <time dateTime={value}>{date}</time> : '未登録'}</p>;
};

export const FirmwareUpdateEntry = ({
  target, description, releases, selectedId, onSelect, disabled, busy, actionLabel,
  onOpen, onReload, error, selectedRelease, children,
}: {
  target: 'ESP32' | 'STM32';
  description: string;
  releases: { id: string; label: string }[];
  selectedRelease?: { version?: string; tagName?: string; firmwareRevision?: number; publishedAt?: string; releaseNotes?: FirmwareReleaseNotes } | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  disabled: boolean;
  busy: boolean;
  actionLabel?: string;
  onOpen: () => void;
  onReload: () => void;
  error?: string | null;
  children?: ReactNode;
}) => {
  const notice = useContext(FirmwareStatusContext)?.[target === 'STM32' ? 'stm32' : 'esp32'];
  const installed = notice?.installedVersion;
  const selectedVersion = selectedRelease?.version ?? selectedRelease?.tagName?.match(/v?(\d+\.\d+\.\d+)/)?.[1];
  const order = installed && selectedVersion ? compareAppVersions(installed, selectedVersion) : null;
  const older = order === 1 || (order === 0 && selectedRelease?.firmwareRevision != null &&
    notice?.installedRevision != null && selectedRelease.firmwareRevision < notice.installedRevision);
  const optional = notice?.state === 'current' && installed && !actionLabel && !error && releases.length > 0;
  const controls = <>
    <label>選択するバージョン
      <IonSelect
        className="firmware-release-select"
        interface="popover"
        interfaceOptions={{ cssClass: 'firmware-release-select-popover' }}
        aria-label={`${target}の更新バージョン`}
        value={selectedId ?? ''}
        disabled={busy || releases.length === 0}
        onIonChange={(event) => onSelect(String(event.detail.value || '') || null)}
      >
        {releases.length === 0 && (
          <IonSelectOption value="">{busy ? '更新情報を確認中…' : '更新データがありません'}</IonSelectOption>
        )}
        {releases.map((release) => (
          <IonSelectOption key={release.id} value={release.id}>{release.label}</IonSelectOption>
        ))}
      </IonSelect>
    </label>
    {older && <p className="ble-settings-message warning" role="alert">選択した版は本体のバージョンより古いものです。</p>}
    <NativeControlButton controlSize="M44" controlVariant="primary" className="firmware-update-entry-primary"
      onClick={onOpen} disabled={disabled}>{actionLabel ?? '更新を準備'}</NativeControlButton>
  </>;
  return <SectionCard title={target === 'STM32' ? (
    <span className="firmware-update-entry-heading">
      <span>STM32 FW更新</span>
      <small>（超音波制御モジュール）</small>
    </span>
  ) : `${target} FW更新`} icon={<CloudUpload size={18} aria-hidden="true" />}
    actions={<NativeControlButton controlSize="I44" controlVariant="ghost" className="ble-settings-action-button ghost"
      aria-label={`${target}の更新情報を再取得`} onClick={onReload} disabled={busy}>
      <RefreshCw size={18} aria-hidden="true" />
    </NativeControlButton>}>
    <div className="firmware-update-entry">
      {!optional && <p>{description}</p>}
      {optional ? <>
        <p>更新は不要です。本体 v{installed} ／ 選択中 {releases.find(({ id }) => id === selectedId)?.label ?? '未選択'}</p>
        <details className="ble-settings-advanced">
          <summary>別のバージョンを選ぶ</summary>
          <div className="firmware-update-entry">{controls}</div>
        </details>
      </> : controls}
      {error && <p className="ble-settings-message danger" role="alert" aria-live="assertive">{error}</p>}
      {selectedRelease && (
        <details className="firmware-release-notes">
          <summary>変更内容・更新情報</summary>
          <div className="firmware-release-notes-body">
            <ReleasePublishedDate value={selectedRelease.publishedAt} />
            {selectedRelease.releaseNotes ? <>
            <section aria-labelledby={`${target.toLowerCase()}-release-notes-ja`}>
              <h4 id={`${target.toLowerCase()}-release-notes-ja`}>日本語</h4>
              <ul>{selectedRelease.releaseNotes.ja.map((note) => <li key={`ja-${note}`}>{note}</li>)}</ul>
            </section>
            <section aria-labelledby={`${target.toLowerCase()}-release-notes-en`}>
              <h4 id={`${target.toLowerCase()}-release-notes-en`}>English</h4>
              <ul>{selectedRelease.releaseNotes.en.map((note) => <li key={`en-${note}`}>{note}</li>)}</ul>
            </section>
            </> : <p className="firmware-release-notes-missing">変更内容は登録されていません。</p>}
          </div>
        </details>
      )}
      {children}
    </div>
  </SectionCard>;
};
