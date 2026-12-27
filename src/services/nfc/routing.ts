/** NFC v2 carries the public product serial's raw six bytes, never a BLE address. */
const SERIAL_HEX = /^[0-9A-F]{12}$/;
const ROUTING_HEX = /^[0-9a-f]{12}$/;
export const NFC_OPEN_URL = 'https://ulsa-evo.strvsn.net/app/open';

export const parseProductSerial = (value: string | null | undefined): string | null => {
  if (!value || !SERIAL_HEX.test(value) || value === '000000000000' || value === 'FFFFFFFFFFFF') return null;
  return value;
};

/** Display only. BLE identity and NFC URLs continue to use the unseparated six bytes. */
export const formatProductSerialForDisplay = (value: string | null | undefined): string | null => {
  const serial = parseProductSerial(value?.toUpperCase());
  return serial ? `${serial.slice(0, 6)}-${serial.slice(6)}` : null;
};

export const parseRoutingId = (value: string | null | undefined): string | null =>
  value && ROUTING_HEX.test(value) && parseProductSerial(value.toUpperCase()) ? value : null;

export const routingIdFromSerial = async (serial: string | null | undefined): Promise<string | null> => {
  const valid = parseProductSerial(serial);
  return valid?.toLowerCase() ?? null;
};

export const nfcOpenUrlForRoutingId = (routingId: string): string => {
  const valid = parseRoutingId(routingId);
  if (!valid) throw new Error('NFCのSNが不正です');
  return `${NFC_OPEN_URL}#nfc=v2-${valid}`;
};

// A general App Link may navigate to the dashboard with a query string.
// Only canonical tag URLs can request a directed connection. Match the raw
// value before URL parsing normalizes credentials, whitespace or dot segments.
const routingIdForPath = (value: string, paths: readonly string[]): string | null => {
  if (typeof value !== 'string') return null;
  const hash = value.indexOf('#');
  if (hash < 0 || !paths.includes(value.slice(0, hash))) return null;
  const fragment = value.slice(hash);
  if (!fragment.startsWith('#nfc=v2-')) return null;
  return parseRoutingId(fragment.slice('#nfc=v2-'.length));
};

export const routingIdFromOpenUrl = (value: string): string | null =>
  routingIdForPath(value, [NFC_OPEN_URL, `${NFC_OPEN_URL}/`]);

/** The NFC guide redirects browser users into the Web app with the same fragment. */
export const routingIdFromAppUrl = (value: string): string | null =>
  routingIdForPath(value, ['https://app.ulsa-evo.strvsn.net/', 'https://app.ulsa-evo.strvsn.net/dashboard']);

/** 0x181A Service Data retains bytes 0..13; v2 product serial bytes are 14..19. */
export const routingIdFromServiceData = (data: DataView): string | null => {
  if (data.byteLength !== 20) return null;
  const value = Array.from({ length: 6 }, (_, i) => data.getUint8(14 + i).toString(16).padStart(2, '0')).join('');
  return parseRoutingId(value);
};
