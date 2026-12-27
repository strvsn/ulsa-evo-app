import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { preferenceEvent } from '../../utils/preferenceNotice';

export function PreferenceNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const failed = new Set<string>();
    const receive = (event: Event) => {
      const { key, saved } = (event as CustomEvent<{ key: string; saved: boolean }>).detail;
      if (saved) {
        failed.delete(key);
        if (!failed.size) setVisible(false);
        return;
      }
      if (failed.has(key)) return;
      failed.add(key);
      setVisible(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setVisible(false), 5000);
    };
    window.addEventListener(preferenceEvent, receive);
    return () => {
      window.removeEventListener(preferenceEvent, receive);
      window.clearTimeout(timer);
    };
  }, []);
  return visible ? createPortal(
    <div className="preference-notice" role="status">設定を保存できません。今回はこのまま使えます。</div>,
    document.body,
  ) : null;
}
