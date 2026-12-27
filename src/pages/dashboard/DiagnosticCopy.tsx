import { useState } from 'react';
import { type LinkStatus } from '../../hooks/ble/linkHealth';
import { NativeControlButton } from '../../components/controls';
import { diagnosis } from './diagnosis';
export function DiagnosticCopy({ status, connected }: { status: LinkStatus; connected: boolean }) {
  const [preview, setPreview] = useState('');
  const [feedback, setFeedback] = useState('');
  return <details onToggle={e => {
    setPreview(e.currentTarget.open ? diagnosis(status, connected) : ''); setFeedback('');
  }}>
    <summary>診断内容を確認</summary>
    <p>最新の通信履歴を基準にした経過時間です。</p>
    <pre style={{ userSelect: 'text', whiteSpace: 'pre-wrap' }}>{preview}</pre>
    <NativeControlButton controlSize="M44" disabled={!preview} onClick={async () => {
      try { await navigator.clipboard.writeText(preview); setFeedback('コピーしました'); }
      catch { setFeedback('上の文章を選択してコピーしてください。'); }
    }}>診断内容をコピー</NativeControlButton>
    <span role="status">{feedback}</span>
  </details>;
}
