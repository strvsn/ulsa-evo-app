import { isIosWebBrowser } from '../ble/platformDetector';
import { Capacitor } from '@capacitor/core';

interface UsbPort {
  open(options: { baudRate: number; bufferSize: number }): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  close(): Promise<void>;
}
interface SerialApi {
  requestPort(options: { filters: { usbVendorId: number; usbProductId: number }[] }): Promise<UsbPort>;
}
const serial = () => (navigator as Navigator & { serial?: SerialApi }).serial;
export function supportsUsb() {
  return Capacitor.getPlatform?.() === 'web' && !isIosWebBrowser() && typeof navigator !== 'undefined' &&
    typeof serial()?.requestPort === 'function';
}

interface Receive {
  signal: AbortSignal;
  ready: () => void;
  receive: (text: string) => void;
}

/** Open from the user gesture. Never take the writer lock or toggle modem lines. */
export async function readWebUsb(api: SerialApi, { signal, ready, receive }: Receive) {
  const port = await api.requestPort({ filters: [{ usbVendorId: 0x303a, usbProductId: 0x1001 }] });
  if (signal.aborted) return;
  await port.open({ baudRate: 115200, bufferSize: 8192 });
  try {
    if (signal.aborted) return;
    const reader = port.readable?.getReader();
    if (!reader) throw new Error('unreadable');
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const decoder = new TextDecoder();
      ready();
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (signal.aborted || done) break;
        receive(decoder.decode(value, { stream: true }));
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  } finally {
    await port.close();
  }
}

export function readUsb(options: Receive): Promise<void> {
  const api = serial();
  if (api && Capacitor.getPlatform?.() === 'web') return readWebUsb(api, options);
  return Promise.reject(new Error('unsupported'));
}

export function usbErrorMessage(reason: unknown) {
  if ((reason instanceof Error || reason instanceof DOMException) && reason.name === 'NotFoundError') return '';
  switch (reason instanceof Error ? reason.message : '') {
    case 'timeout': return '通常計測モードを確認してください';
    case 'detached': return 'USBが外れました';
    default: return 'USB接続を確認してください';
  }
}
