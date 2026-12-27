import { IonLabel, IonSegment } from '@ionic/react';
import { IonicControlSegmentButton } from '../controls';

export type LogIntervalTarget = 'card' | 'browser';

export function RecordingTarget({ target, onSelect }: {
  target: LogIntervalTarget;
  onSelect: (value: LogIntervalTarget) => void;
}) {
  return (
    <IonSegment
      className="log-interval-target-segment"
      value={target}
      aria-label="記録間隔を変更する対象"
      onIonChange={(event) => {
        const value = event.detail.value;
        if (value === 'card' || value === 'browser') onSelect(value);
      }}
    >
      <IonicControlSegmentButton controlSize="M44" selectionState={target === 'card' ? 'on' : 'off'} tone="accent" value="card">
        <IonLabel>カード</IonLabel>
      </IonicControlSegmentButton>
      <IonicControlSegmentButton controlSize="M44" selectionState={target === 'browser' ? 'on' : 'off'} tone="accent" value="browser">
        <IonLabel>アプリ</IonLabel>
      </IonicControlSegmentButton>
    </IonSegment>
  );
}
