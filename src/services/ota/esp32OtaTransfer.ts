export interface Esp32OtaSession {
  ssid: string;
  password: string;
  token: string;
  ip: string;
  nodeId?: number;
  sessionOrigin?: 'ble' | 'initial_setup' | 'recovery';
  targetProfile?: 'demo';
}

export interface Esp32OtaHttpStatus {
  state: string;
  portalActive: boolean;
  updating: boolean;
  appDriven?: boolean;
  recoveryPortal?: boolean;
  initialSetup?: boolean;
  sessionOrigin?: 'ble' | 'initial_setup' | 'recovery' | string;
  targetProfile?: 'demo' | string | null;
  purpose?: 'esp32_ota' | 'stm32_update' | string;
  nodeId?: number;
  ssid?: string;
  progress: number;
  uploadedBytes: number;
  totalBytes: number;
  remainingSeconds: number;
  firmwareVersion: string;
  firmwareVersionCode?: number;
  firmwareRevision?: number;
  firmwareCommit?: string;
  firmwareProfile?: 'demo' | 'initial' | string;
  firmwareDirty?: boolean;
  firmwareBuildContract?: string;
  error: string | null;
}

export interface Esp32OtaUploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

const getBaseUrl = (session: Esp32OtaSession): string =>
  `http://${session.ip || '192.168.4.1'}`;

const getTokenQuery = (session: Esp32OtaSession): string =>
  `token=${encodeURIComponent(session.token)}`;

export const readEsp32OtaHttpStatus = async (
  session: Esp32OtaSession,
  signal?: AbortSignal
): Promise<Esp32OtaHttpStatus> => {
  const response = await fetch(`${getBaseUrl(session)}/status?${getTokenQuery(session)}`, {
    cache: 'no-store',
    redirect: 'error',
    mode: 'cors',
    signal,
  });
  if (response.status !== 200 || response.redirected) {
    throw new Error(`OTA status failed: HTTP ${response.status}`);
  }
  return response.json() as Promise<Esp32OtaHttpStatus>;
};

// Only explicit responses defined by the device mean the upload was rejected.
// A timeout, abort or proxy error may arrive after Update.end succeeded.
export class Esp32UploadRejected extends Error {}

// Exact errors from the ESP32 portal, Demo image validator and Arduino Update.
const rejectionReasons = new Set([
  'Upload aborted', 'Upload rejected', 'Firmware file must be a .bin file',
  'Not enough OTA partition space', 'Initial Demo validation failed',
  'Firmware SHA-256 initialization failed', 'Firmware SHA-256 update failed',
  'Firmware SHA-256 finalization failed', 'Demo firmware SHA-256 mismatch',
  'multiple_firmware_identities', 'demo_firmware_identity_missing_or_mismatched',
  'Flash Write Failed', 'Flash Erase Failed', 'Flash Read Failed', 'Not Enough Space',
  'Bad Size Given', 'Stream Read Timeout', 'MD5 Check Failed', 'Wrong Magic Byte',
  'Could Not Activate The Firmware', 'Partition Could Not be Found', 'Bad Argument', 'Aborted',
]);
export const isEsp32UploadRejection = (reason: unknown) =>
  typeof reason === 'string' && rejectionReasons.has(reason);

export const uploadEsp32Firmware = (
  session: Esp32OtaSession,
  file: File,
  onProgress?: (progress: Esp32OtaUploadProgress) => void
): Promise<string> => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  const formData = new FormData();
  formData.append('firmware', file, file.name || 'firmware.bin');

  xhr.open('POST', `${getBaseUrl(session)}/doUpdate?${getTokenQuery(session)}`);
  xhr.timeout = 10 * 60 * 1000;

  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const percent = Math.round((event.loaded / event.total) * 100);
    onProgress?.({ loaded: event.loaded, total: event.total, percent });
  };

  xhr.onload = () => {
    // A partial page (even with the correct title) leaves the outcome unknown.
    if (xhr.status === 200 && /<title>ULSA EVO - Update Success<\/title>/i.test(xhr.responseText) &&
        /<h1>Update Complete<\/h1>/i.test(xhr.responseText) &&
        /<\/body>\s*<\/html>\s*$/i.test(xhr.responseText)) {
      resolve(xhr.responseText);
      return;
    }
    if ((xhr.status === 400 && isEsp32UploadRejection(xhr.responseText)) ||
        (xhr.status === 403 && xhr.responseText === 'Forbidden') ||
        (xhr.status === 409 && xhr.responseText === 'Initial setup session is not claimed') ||
        (xhr.status === 500 && xhr.responseText.startsWith('Update failed: '))) {
      reject(new Esp32UploadRejected('本体が更新データを受け付けませんでした。'));
      return;
    }
    reject(new Error('OTA upload response not confirmed'));
  };
  xhr.onerror = () => reject(new Error('OTA upload connection error'));
  xhr.ontimeout = () => reject(new Error('OTA upload timed out'));
  xhr.onabort = () => reject(new Error('OTA upload interrupted'));
  xhr.send(formData);
});
