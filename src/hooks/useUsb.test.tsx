import { UsbConnectionCard } from '../pages/dashboard/UsbConnectionCard';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUsb } from './useUsb';
import { crc16 } from '../services/usb/measurement';
import { readUsb } from '../services/usb/transport';
import { formatBrowserLogCsvRow } from '../services/browserLog/csv';

vi.mock('../services/usb/transport', async importOriginal => ({
  ...await importOriginal<typeof import('../services/usb/transport')>(),
  supportsUsb: () => true,
  readUsb: vi.fn(),
}));

const begin = async () => {
  vi.useFakeTimers();
  let port!: Parameters<typeof readUsb>[0];
  vi.mocked(readUsb).mockImplementation(async options => {
    port = options;
    options.ready();
    return new Promise(resolve => options.signal.addEventListener('abort', () => resolve()));
  });
  const h = renderHook((available: boolean) => useUsb(available), { initialProps: true });
  const timeline = vi.fn(), display = vi.fn();
  h.result.current.subscribeTimelineSamples(timeline);
  h.result.current.subscribeDisplaySamples(display);
  await act(async () => h.result.current.connect());
  return { ...h, port, timeline, display };
};
const frame = (seq: number, valid = true) => {
  const payload = 'EVO,1,123,' + seq + ',' + seq * 20 + ',50,' + (valid ? '1,255' : '0,255') +
    ',90.00,2.25,-2.20,-12.34,341.20,' + (valid ? 192 : 128) + ',255,255,0,F,ABCDE001,' + (valid ? '0' : '4');
  return '$' + payload + '*' + crc16(payload) + '\n';
};
function firstPair(port: Parameters<typeof readUsb>[0], seq = 1, valid = true) {
  act(() => port.receive(frame(seq)));
  act(() => { vi.advanceTimersByTime(250); port.receive(frame(seq + 1, valid)); });
}
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.clearAllMocks(); });

it('publishes all records before rendering, preserves host arrival and clears invalid measurements', async () => {
  const { port, timeline, display, result } = await begin();
  const now = Date.now();
  expect(result.current.phase).toBe('waiting');
  firstPair(port, 1, false);
  act(() => { vi.advanceTimersByTime(1000); port.receive(frame(4)); });
  expect(timeline.mock.calls.map(([sample]) => sample.timestamp)).toEqual([now, now + 20, now + 60]);
  expect(timeline.mock.calls.map(([, source]) => source)).toEqual(['usb:1', 'usb:1', 'usb:1']);
  expect(timeline.mock.calls[2][0].usb).toEqual({ receivedAt: now + 1250, interrupted: true });
  const invalid = display.mock.calls[1][0].latestSample;
  expect(invalid.windSpeed).toBeNaN();
  expect(formatBrowserLogCsvRow(invalid, now).split(',').slice(3, 9)).toEqual(['', '', '', '', '', '0']);
  expect(result.current.stats?.missing).toBe(1);
  const late = vi.fn();
  result.current.subscribeDisplaySamples(late);
  expect(late.mock.calls[0][0].latestSample.timestamp).toBe(now + 60);
  await act(async () => result.current.disconnect());
  act(() => port.receive(frame(5)));
  expect(timeline).toHaveBeenCalledTimes(3);
  expect(result.current.active).toBe(false);
});

it('clears stale data, resumes on a real sample and releases ownership on a BLE transition', async () => {
  const { port, result, rerender } = await begin();
  firstPair(port);
  act(() => vi.advanceTimersByTime(2200));
  expect(result.current.phase).toBe('stale');
  const late = vi.fn();
  result.current.subscribeDisplaySamples(late);
  expect(late).not.toHaveBeenCalled();
  act(() => port.receive(frame(3)));
  expect(result.current.phase).toBe('live');
  await act(async () => rerender(false));
  expect(port.signal.aborted).toBe(true);
  expect(result.current.active).toBe(false);
});

it('does not claim a device when only commands or boot messages arrive', async () => {
  const { port, result } = await begin();
  act(() => port.receive('ready\nVersion: 1\n'));
  await act(async () => { await vi.advanceTimersByTimeAsync(7250); });
  expect(result.current.message).toContain('通常計測');
  expect(port.signal.aborted).toBe(true);
});

it('uses the BLE label for the visible and accessible connection choice and USB guidance', async () => {
  const { result } = renderHook(() => useUsb(true));
  const connect = vi.fn(), onBle = vi.fn(), onDisconnect = vi.fn();
  const view = render(<UsbConnectionCard usb={{ ...result.current, connect }} onBle={onBle} onDisconnect={onDisconnect} />);
  const ble = view.getByRole('button', { name: 'BLEで本体に接続' });
  const usb = view.getByRole('button', { name: 'USBで本体に接続' });
  expect(ble.textContent?.trim()).toBe('BLE');
  expect(usb.textContent?.trim()).toBe('USB');
  fireEvent.click(ble);
  expect(onBle).toHaveBeenCalledTimes(1);
  expect(connect).not.toHaveBeenCalled();
  fireEvent.click(usb);
  expect(connect).toHaveBeenCalledTimes(1);
  const live = await begin();
  firstPair(live.port);
  view.rerender(<UsbConnectionCard usb={live.result.current} onBle={onBle} onDisconnect={onDisconnect} />);
  expect(view.container).toHaveTextContent('BLE接続が必要です');
  expect(view.container).not.toHaveTextContent(/bluetooth|ブルートゥース/i);
});

it('closes an unsupported USB session without exposing live or recorded data, then permits a new session', async () => {
  const { result, port, display, timeline, rerender } = await begin();
  const line = 'Node:123 Valid:1 Dir:173deg Speed: 0.02m/s Head: -0.02m/s Temp: 24.3degC Sound:345.90m/s\n';
  act(() => port.receive('Node:123 Valid:1 SD50_Q\n' + line.slice(0, 17)));
  expect(result.current.phase).toBe('waiting');
  await act(async () => port.receive(line.slice(17) + frame(1)));
  expect(port.signal.aborted).toBe(true);
  expect(result.current).toMatchObject({ deviceId: 'usb:1', active: false, connected: false, updateRequired: true });
  expect(result.current.sample).toBeUndefined();
  expect(display).not.toHaveBeenCalled();
  expect(timeline).not.toHaveBeenCalled();
  rerender(false);
  rerender(true);
  expect(result.current.updateRequired).toBeUndefined();
  await act(async () => result.current.connect());
  const next = vi.mocked(readUsb).mock.calls.at(-1)![0];
  act(() => port.receive(line));
  firstPair(next, 2);
  expect(result.current).toMatchObject({ deviceId: 'usb:2', active: true, connected: true });
  expect(timeline).toHaveBeenCalledTimes(2);
  await act(async () => result.current.disconnect());
});

it('withholds a queued tail from the live display and CSV even if it trickles in separate reads', async () => {
  const { port, result, timeline, display } = await begin();
  act(() => {
    port.receive(frame(12));
    vi.advanceTimersByTime(90);
    port.receive(frame(13) + frame(14));
    vi.advanceTimersByTime(100);
    port.receive(frame(2311));
  });
  expect(result.current.phase).toBe('waiting');
  expect(display).not.toHaveBeenCalled();
  expect(timeline).not.toHaveBeenCalled();
  const start = Date.now();
  act(() => {
    vi.advanceTimersByTime(260);
    port.receive(frame(2312) + frame(2313));
  });
  expect(result.current.connected).toBe(true);
  expect(timeline.mock.calls.map(([sample]) => sample.timestamp)).toEqual([start, start + 20, start + 40]);
  expect(result.current.stats?.missing).toBe(0);
  expect(display).toHaveBeenCalledTimes(3);
  await act(async () => result.current.disconnect());
});

it('cancels an unconfirmed batch without opening a recording or leaking it into a new session', async () => {
  const { port, timeline, display, result } = await begin();
  act(() => port.receive(frame(1) + frame(2)));
  expect(result.current.connected).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(7100); });
  expect(result.current.noMeasurement).toBe(true);
  expect(timeline).not.toHaveBeenCalled();
  expect(display).not.toHaveBeenCalled();
  await act(async () => result.current.connect());
  const next = vi.mocked(readUsb).mock.calls.at(-1)![0];
  firstPair(next, 41000);
  expect(timeline.mock.calls.map(([, id]) => id)).toEqual(['usb:2', 'usb:2']);
  await act(async () => result.current.disconnect());
});
