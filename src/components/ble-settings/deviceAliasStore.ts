import { parseProductSerial } from '../../services/nfc/routing';

export const key = (serial: string) => 'ulsa-evo.alias.v1.' + serial;

export function localAlias(raw?: string | null) {
  const serial = parseProductSerial(raw?.toUpperCase());
  try { return serial ? localStorage.getItem(key(serial))?.slice(0, 24) || '' : ''; }
  catch { return ''; }
}
