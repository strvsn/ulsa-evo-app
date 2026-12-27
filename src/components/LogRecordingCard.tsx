import { IconDatabase } from '@tabler/icons-react';
import { AppWindow, CirclePlay, CircleStop, Database } from 'lucide-react';
import {
  type LogRecordingDestination,
  type LogRecordingDestinationStatus,
} from '../hooks/logging/logRecordingVisuals';
import { NativeControlButton } from './controls';
import { memo, useEffect, useState } from 'react';

type LogRecordingCardProps = {
  active: boolean;
  disabled: boolean;
  hasError: boolean;
  modeLabel: string;
  elapsedLabel: string;
  actionTitle: string;
  wired?: boolean;
  cardHint?: string;
  recordingNotice?: string;
  interrupted?: boolean;
  destinations: LogRecordingDestinationStatus[];
  canChangeDestinations: boolean;
  onToggleDestination: (destination: LogRecordingDestination) => void;
  onToggle: () => void;
};

const destinationLabel = (destination: LogRecordingDestinationStatus['destination']) =>
  destination === 'card' ? 'カード内保存' : 'アプリ内保存';

const destinationDisplayLabel = (destination: LogRecordingDestination, recording: boolean) =>
  recording
    ? destination === 'card' ? 'カード内記録中' : 'アプリ内記録中'
    : destination === 'card' ? 'カード' : 'アプリ';

const destinationStateLabel = (state: LogRecordingDestinationStatus['state']) => ({
  disabled: '無効',
  ready: '利用可能',
  recording: '記録中',
  error: '異常',
})[state];

const destinationOrder: LogRecordingDestination[] = ['card', 'browser'];

const areLogRecordingCardPropsEqual = (
  previous: LogRecordingCardProps,
  next: LogRecordingCardProps,
): boolean => (
  previous.wired === next.wired &&
  previous.cardHint === next.cardHint &&
  previous.interrupted === next.interrupted &&
  previous.recordingNotice === next.recordingNotice &&
  previous.active === next.active &&
  previous.disabled === next.disabled &&
  previous.hasError === next.hasError &&
  previous.modeLabel === next.modeLabel &&
  previous.elapsedLabel === next.elapsedLabel &&
  previous.actionTitle === next.actionTitle &&
  previous.canChangeDestinations === next.canChangeDestinations &&
  previous.onToggleDestination === next.onToggleDestination &&
  previous.onToggle === next.onToggle &&
  previous.destinations.length === next.destinations.length &&
  previous.destinations.every((destination, index) => (
    destination.destination === next.destinations[index]?.destination &&
    destination.selected === next.destinations[index]?.selected &&
    destination.state === next.destinations[index]?.state &&
    destination.detail === next.destinations[index]?.detail
  ))
);

const destinationToggleLabel = (
  destination: LogRecordingDestination,
  state: LogRecordingDestinationStatus['state'],
  selected: boolean,
  canChange: boolean
) => {
  const label = destinationLabel(destination);
  if (state === 'recording') return `${label}は記録中のため変更できません`;
  if (!canChange) return `${label}はログ操作中のため変更できません`;
  return selected ? `${label}を無効にする` : `${label}を有効にする`;
};

const DestinationIcon = ({ destination }: Pick<LogRecordingDestinationStatus, 'destination'>) => (
  destination === 'card'
    ? <IconDatabase className="ulsa-icon" data-testid="log-recording-destination-icon-card" size={14} stroke={1.9} aria-hidden="true" />
    : <AppWindow className="ulsa-icon" data-testid="log-recording-destination-icon-browser" size={14} strokeWidth={1.9} aria-hidden="true" />
);

export const LogRecordingCard = memo(({
  active,
  disabled,
  hasError,
  modeLabel,
  elapsedLabel,
  actionTitle,
  wired, cardHint,
  recordingNotice,
  interrupted,
  destinations,
  canChangeDestinations,
  onToggleDestination,
  onToggle,
}: LogRecordingCardProps) => {
  const [showNotice, setShowNotice] = useState(false);
  useEffect(() => {
    setShowNotice(Boolean(recordingNotice));
    if (!recordingNotice) return;
    const timer = window.setTimeout(() => setShowNotice(false), 4000);
    return () => window.clearTimeout(timer);
  }, [recordingNotice]);
  const destinationStatuses = new Map(destinations.map((status) => [status.destination, status]));
  const app = destinationStatuses.get('browser');
  const appRecordingActive = app?.state === 'recording' || app?.detail === '受信待ち';

  return (
    <section
      className={`log-recording-card ${active ? 'is-active' : ''} ${hasError ? 'has-recording-error' : ''}`}
      data-testid="log-recording-card"
      data-log-mode={modeLabel}
    >
      <div className="log-recording-card-content">
        <div className="log-recording-card-identity">
          <Database
            className="log-recording-card-icon ulsa-icon"
            data-testid="log-recording-icon"
            size={21}
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="log-recording-card-title">保存先</span>
        </div>

        <div className="log-recording-card-destinations" aria-label="保存先の状態">
          {destinationOrder.map((destination) => {
            const status = destinationStatuses.get(destination);
            const state = status?.state ?? 'disabled';
            const notice = destination === 'browser' && showNotice && state !== 'recording' && recordingNotice;
            const detail = destination === 'card' ? (wired ? cardHint : status?.detail ?? cardHint)
              : state === 'error' ? '保存エラー' : status?.detail || (notice ? interrupted ? '中断あり' : '記録終了' : undefined);
            const label = detail === 'I2C計測へ戻す' ? '計測に戻す'
              : detail && detail.length > 6 ? '要確認' : detail;
            const explanation = detail === '未確認' ? 'カードの記録状況は再接続後に確認できます。'
              : detail === '受信待ち' ? '未受信の区間は欠測になります。'
              : notice || undefined;
            const selected = status?.selected ?? false;
            const stateLabel = [
              `${destinationLabel(destination)}: ${detail && state === 'ready' ? '待機' : selected && state === 'disabled' ? '選択中・利用不可' : destinationStateLabel(state)}`,
              detail, explanation,
            ].filter(Boolean).join('、');
            const toggleLabel = wired
              ? destination === 'card' ? 'カードの操作にはBLE接続が必要です' : 'USB接続時はアプリに記録します'
              : destinationToggleLabel(destination, state, selected, canChangeDestinations);
            return (
              <NativeControlButton
                key={destination}
                controlSize="M44"
                selectionState={selected ? 'on' : 'off'}
                tone={state === 'ready' ? 'success' : state === 'error' ? 'warning' : 'neutral'}
                className={`log-recording-card-destination is-${state} ${selected ? 'is-selected' : 'is-unselected'}`}
                data-testid={`log-recording-destination-${destination}`}
                aria-label={`${stateLabel}。${toggleLabel}`}
                aria-pressed={selected}
                title={detail ? [detail, explanation, toggleLabel].filter(Boolean).join('。') : toggleLabel}
                disabled={!canChangeDestinations || state === 'recording'}
                onClick={() => onToggleDestination(destination)}
              >
                <span className="log-recording-card-destination-icon-wrap">
                  <DestinationIcon destination={destination} />
                  {!selected && (
                    <span
                      className="log-recording-card-destination-disabled-mark"
                      data-testid={`log-recording-destination-disabled-mark-${destination}`}
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span
                  className="log-recording-card-destination-label"
                  data-testid={detail ? `log-recording-destination-detail-${destination}` : undefined}
                  aria-live="polite"
                >
                  {label || destinationDisplayLabel(destination, state === 'recording')}
                </span>
              </NativeControlButton>
            );
          })}
        </div>

        {appRecordingActive && (
          <div className="log-recording-card-metric log-recording-card-elapsed-metric">
            <span className="log-recording-card-metric-label">記録開始から</span>
            <time
              className="log-recording-card-elapsed"
              data-testid="log-recording-elapsed"
              aria-label="アプリ内ログの経過時間"
            >
              {elapsedLabel}
            </time>
          </div>
        )}

        <NativeControlButton
          controlSize="M44"
          controlVariant={active ? 'destructive' : 'primary'}
          tone={active ? 'danger' : 'accent'}
          selectionState={active ? 'on' : 'off'}
          className="log-recording-card-action"
          data-testid="log-recording-action"
          onClick={onToggle}
          disabled={disabled}
          title={actionTitle}
          aria-label={actionTitle}
        >
          {active
            ? <CircleStop className="ulsa-icon" size={17} strokeWidth={1.9} aria-hidden="true" />
            : <CirclePlay className="ulsa-icon" size={17} strokeWidth={1.9} aria-hidden="true" />}
          <span>{active ? '記録停止' : '記録開始'}</span>
        </NativeControlButton>
      </div>
    </section>
  );
}, areLogRecordingCardPropsEqual);
