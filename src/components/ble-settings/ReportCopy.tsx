import { useState } from 'react';
import type { ShippingReport } from '../../types/shippingReport';
import { NativeControlButton } from '../controls';
import { reportText } from './reportIdentity';
export function ReportCopy({ report }: { report: ShippingReport }) {
  const [copy, setCopy] = useState('');
  const text = reportText(report);
  return <details className="ble-settings-advanced">
    <summary>検査記録の控えを確認</summary>
    <p className="ble-settings-note">本体のS/Nを含みます。内容を確認してから保存してください。</p>
    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{text}</pre>
    <div className="browser-log-session-actions">
      <NativeControlButton controlSize="M44" controlVariant="secondary" onClick={() => {
        const page = window.open('', '_blank');
        if (!page || page === window) { setCopy('印刷画面を開けません。テキストで保存してください。'); return; }
        page.opener = null;
        page.document.title = 'ULSA EVO 検査記録の控え';
        const content = page.document.createElement('pre');
        content.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font:10pt/1.65 sans-serif';
        for (const row of text.split('\n')) {
          const line = page.document.createElement('div');
          line.style.breakInside = 'avoid';
          line.textContent = row || ' ';
          content.append(line);
        }
        page.document.body.replaceChildren(content);
        page.print();
      }}>印刷用プレビュー</NativeControlButton>
      <NativeControlButton controlSize="M44" controlVariant="secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopy('コピーしました'); }
        catch { setCopy('上の文章を選択してコピーしてください。'); }
      }}>控えをコピー</NativeControlButton>
      <NativeControlButton controlSize="M44" controlVariant="secondary" onClick={() => {
        const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }));
        const anchor = document.createElement('a');
        anchor.download = 'ULSA-EVO-report.txt';
        anchor.href = url;
        try { anchor.click(); setCopy('保存先をご確認ください。保存できない場合はコピーしてください。'); }
        finally { window.setTimeout(() => URL.revokeObjectURL(url), 30000); }
      }}>テキストで保存</NativeControlButton>
    </div>
    {copy && <p role="status">{copy}</p>}
  </details>;
}
