import { useState } from 'react';
import { parseProductSerial } from '../../services/nfc/routing';
import { NativeControlButton } from '../controls';
import { key, localAlias } from './deviceAliasStore';
export function DeviceAlias({ serial }: { serial: string }) {
  const [saved, setSaved] = useState(() => localAlias(serial));
  const [value, setValue] = useState(saved);
  const next = value.trim();
  const deleting = Boolean(saved) && !next;
  const [message, setMessage] = useState('');
  if (!parseProductSerial(serial)) return null;
  return <details className="ble-settings-advanced">
    <summary>この端末での呼び名</summary>
    <div className="alias-fields">
      <label>本体の別名
        <input type="text" maxLength={24} value={value} placeholder="例　屋上" onChange={e => {
          setMessage(''); setValue(e.target.value);
        }} />
      </label>
      <NativeControlButton controlSize="M44" controlVariant={deleting ? 'secondary' : 'primary'}
        className={deleting ? 'ble-settings-action-button danger' : 'ble-settings-action-button primary device-setting-save'}
        disabled={next === saved} onClick={() => {
          try {
            if (deleting) localStorage.removeItem(key(serial));
            else localStorage.setItem(key(serial), next);
            setSaved(next);
            setValue(next);
            setMessage(deleting ? '別名を削除しました' : 'この端末に保存しました');
          } catch { setMessage(deleting ? '別名を削除できません。' : '別名を保存できません。'); }
        }}>{deleting ? '別名を削除' : '別名を保存'}</NativeControlButton>
      {message && <p role="status" className="ble-settings-message">{message}</p>}
    </div>
  </details>;
}
