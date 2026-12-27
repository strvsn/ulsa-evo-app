import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../contracts/shipping-report-v1.fixture.json';
import { readShippingReport } from './shippingReportRead';
import { readCapacitorShippingReport, readWebShippingReport, readWebShippingReportFromServer } from './shippingReportAccessors';
import { CHARACTERISTIC_UUIDS } from './bleConstants';

const native = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('@capacitor-community/bluetooth-le', () => ({ BleClient: native }));
const data = () => new DataView(Uint8Array.from(fixture.bytes).buffer);
const status = (state = 2, epoch = 7, error = 0) => {
  const view = new DataView(new ArrayBuffer(20));
  view.setUint8(0, 1); view.setUint8(1, state); view.setUint8(2, error);
  view.setUint32(4, epoch, true); view.setUint16(8, 288, true);
  view.setUint32(10, Number.parseInt(fixture.crc32, 16), true);
  view.setUint8(14, 1); view.setUint8(15, 0x10);
  return view;
};
const transport = () => ({ load: vi.fn().mockResolvedValue(undefined),
  readControl: vi.fn().mockImplementation(async () => status()), readData: vi.fn().mockImplementation(async () => data()), isCurrent: vi.fn(() => true) });
const platformTransport = (platform: 'web' | 'native') => {
  const io = transport();
  const get = vi.fn(async (_service: string, uuid: string) => ({
    readValue: uuid === CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL ? io.readControl : io.readData,
    writeValueWithResponse: io.load,
  } as unknown as BluetoothRemoteGATTCharacteristic));
  native.write.mockImplementation(io.load);
  native.read.mockImplementation(async (_id, _service, uuid) =>
    uuid === CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL ? io.readControl() : io.readData());
  return { ...io, read: () => platform === 'web'
    ? readWebShippingReport(get, io.isCurrent) : readCapacitorShippingReport('device1', io.isCurrent) };
};

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe('shipping report transactional read', () => {
  it('waits for READY then validates full data and final epoch without adding Notify subscriptions', async () => {
    vi.useFakeTimers();
    const io = transport(); io.readControl.mockResolvedValueOnce(status(1));
    const pending = readShippingReport(io);
    await vi.advanceTimersByTimeAsync(150);
    const report = await pending;
    expect(report.serialNumber).toBe('010203-040506');
    expect(io.load).toHaveBeenCalledOnce(); expect(io.readControl).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects final epoch changes and short long-read results', async () => {
    vi.useFakeTimers();
    const io = transport(); io.readControl.mockResolvedValueOnce(status()).mockResolvedValueOnce(status(2, 8));
    await expect(readShippingReport(io)).rejects.toThrow('変更');
    const short = transport(); short.readData.mockResolvedValue(new DataView(new ArrayBuffer(22)));
    await expect(readShippingReport(short)).rejects.toThrow('長さ');
    const stale = transport(); stale.readControl.mockResolvedValueOnce(status()).mockResolvedValueOnce(status(4));
    await expect(readShippingReport(stale)).rejects.toMatchObject({ kind: 'stale' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([[3, 1, '対応'], [3, 2, '利用'], [3, 5, '整合'], [4, 0, 'すべて']])('handles state %s error %s without reconnecting or writing configuration', async (state, error, message) => {
    vi.useFakeTimers();
    const io = transport(); io.readControl.mockResolvedValue(status(state, 7, error));
    await expect(readShippingReport(io)).rejects.toThrow(message);
    expect(io.readData).not.toHaveBeenCalled(); expect(io.load).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not continue the transaction after connection generation changes', async () => {
    vi.useFakeTimers();
    const io = transport(); io.load.mockImplementation(async () => { io.isCurrent.mockReturnValue(false); });
    await expect(readShippingReport(io)).rejects.toThrow('接続'); expect(io.readControl).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds a stalled GATT request to 2.5 seconds', async () => {
    vi.useFakeTimers(); const io = transport();
    let finish!: () => void;
    io.load.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const result = expect(readShippingReport(io)).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(2500); await result;
    expect(vi.getTimerCount()).toBe(0);
    finish(); await vi.advanceTimersByTimeAsync(10000);
    expect(io.readControl).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds a never-ready report to 10 seconds with no extra request afterwards', async () => {
    vi.useFakeTimers(); const io = transport(); io.readControl.mockResolvedValue(status(1));
    const result = expect(readShippingReport(io)).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(10000); await result;
    expect(vi.getTimerCount()).toBe(0);
    const calls = io.readControl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000); expect(io.readControl).toHaveBeenCalledTimes(calls);
  });
  it('ends a deadline shorter than the polling delay without leaving a delayed wakeup', async () => {
    vi.useFakeTimers(); const io = transport(); io.readControl.mockResolvedValue(status(1));
    const result = expect(readShippingReport(io, Date.now() + 15)).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(15); await result;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(io.readControl).toHaveBeenCalledOnce(); expect(io.readData).not.toHaveBeenCalled();
  });
  it('stops after invalidation during the polling delay without another GATT request', async () => {
    vi.useFakeTimers(); const io = transport(); io.readControl.mockResolvedValue(status(1));
    const result = expect(readShippingReport(io)).rejects.toThrow('接続');
    await vi.advanceTimersByTimeAsync(0); io.isCurrent.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(150); await result;
    expect(io.readControl).toHaveBeenCalledOnce(); expect(io.readData).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('identical Web / Capacitor report contract', () => {
  it('does not issue characteristic discovery after a service resolves later than a failed job', async () => {
    vi.useFakeTimers();
    let finish!: (service: BluetoothRemoteGATTService) => void;
    const getPrimaryService = vi.fn(() => new Promise<BluetoothRemoteGATTService>((resolve) => { finish = resolve; }));
    const getCharacteristic = vi.fn().mockResolvedValue(null);
    const result = expect(readWebShippingReportFromServer({ getPrimaryService } as unknown as BluetoothRemoteGATTServer, () => true))
      .rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(2500); await result;
    expect(vi.getTimerCount()).toBe(0);
    finish({ getCharacteristic } as unknown as BluetoothRemoteGATTService);
    await vi.advanceTimersByTimeAsync(10000);
    expect(getPrimaryService).toHaveBeenCalledOnce(); expect(getCharacteristic).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['web', 'native'] as const)('cleans timers after %s success or failure without later reads', async (platform) => {
    vi.useFakeTimers(); const io = platformTransport(platform);
    expect(await io.read()).toMatchObject({ serialNumber: '010203-040506' });
    expect(vi.getTimerCount()).toBe(0);
    io.readData.mockRejectedValueOnce(new Error('radio'));
    await expect(io.read()).rejects.toThrow('radio');
    expect(vi.getTimerCount()).toBe(0);
    const reads = io.readControl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(io.readControl).toHaveBeenCalledTimes(reads); expect(io.load).toHaveBeenCalledTimes(2);
  });
  it.each(['web', 'native'] as const)('stops %s never-ready polling at its deadline with no residual timer', async (platform) => {
    vi.useFakeTimers(); const io = platformTransport(platform); io.readControl.mockResolvedValue(status(1));
    const result = expect(io.read()).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(10000); await result;
    expect(vi.getTimerCount()).toBe(0);
    const reads = io.readControl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(io.readControl).toHaveBeenCalledTimes(reads); expect(io.readData).not.toHaveBeenCalled();
  });
  it.each(['web', 'native'] as const)('ignores a %s control read that completes after its GATT timeout', async (platform) => {
    vi.useFakeTimers(); const io = platformTransport(platform);
    let finish!: (value: DataView) => void;
    io.readControl.mockImplementation(() => new Promise<DataView>((resolve) => { finish = resolve; }));
    const result = expect(io.read()).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(2500); await result;
    expect(vi.getTimerCount()).toBe(0);
    const loads = io.load.mock.calls.length;
    finish(status()); await vi.advanceTimersByTimeAsync(10000);
    expect(io.load).toHaveBeenCalledTimes(loads); expect(io.readControl).toHaveBeenCalledOnce();
    expect(io.readData).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['web', 'native'] as const)('drops a late %s data read after disconnection or device change', async (platform) => {
    vi.useFakeTimers(); const io = platformTransport(platform);
    let finish!: (value: DataView) => void;
    io.readData.mockImplementation(() => new Promise<DataView>((resolve) => { finish = resolve; }));
    const result = expect(io.read()).rejects.toThrow('接続');
    await vi.advanceTimersByTimeAsync(0);
    const reads = io.readControl.mock.calls.length;
    io.isCurrent.mockReturnValue(false); finish(data()); await result;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(io.readControl).toHaveBeenCalledTimes(reads); expect(io.load).toHaveBeenCalledOnce();
  });
  it('uses strict report-only discovery: optional NotFound is unsupported, network and GATT busy are retryable errors', async () => {
    const getPrimaryService = vi.fn().mockRejectedValue(new DOMException('absent', 'NotFoundError'));
    const server = { getPrimaryService } as unknown as BluetoothRemoteGATTServer;
    expect(await readWebShippingReportFromServer(server, () => true)).toBeNull();
    for (const error of [new DOMException('radio', 'NetworkError'), new Error('GATT operation already in progress')]) {
      getPrimaryService.mockRejectedValue(error);
      await expect(readWebShippingReportFromServer(server, () => true)).rejects.toBe(error);
    }
    const getCharacteristic = vi.fn().mockRejectedValue(new DOMException('missing', 'NotFoundError'));
    getPrimaryService.mockResolvedValue({ getCharacteristic });
    expect(await readWebShippingReportFromServer(server, () => true)).toBeNull();
    getCharacteristic.mockRejectedValue(new Error('GATT busy'));
    await expect(readWebShippingReportFromServer(server, () => true)).rejects.toThrow('GATT busy');
  });
  it('uses the same LOAD payload and complete 288-byte Read on both platforms', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn(async (_service: string, uuid: string) => ({
      readValue: async () => uuid === CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL ? status() : data(),
      writeValueWithResponse: write,
    } as unknown as BluetoothRemoteGATTCharacteristic));
    native.write.mockResolvedValue(undefined);
    native.read.mockImplementation(async (_id, _service, uuid) => uuid === CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL ? status() : data());
    const web = await readWebShippingReport(get, () => true);
    const cap = await readCapacitorShippingReport('device1', () => true);
    expect(cap).toEqual(web);
    expect(Array.from(new Uint8Array(write.mock.calls[0][0]))).toEqual([1, 1, 0, 0]);
    const nativePayload = native.write.mock.calls[0][3] as DataView;
    expect(Array.from(new Uint8Array(nativePayload.buffer))).toEqual([1, 1, 0, 0]);
    expect(native.read.mock.calls.every((call) => call[3]?.timeout === 2500)).toBe(true);
  });
  it('keeps an absent optional characteristic unsupported on both platforms', async () => {
    expect(await readWebShippingReport(vi.fn().mockResolvedValue(null), () => true)).toBeNull();
    native.read.mockRejectedValue(new Error('Characteristic not found'));
    expect(await readCapacitorShippingReport('old', () => true)).toBeNull();
    native.read.mockRejectedValue(new Error('Radio failure'));
    await expect(readCapacitorShippingReport('radio', () => true)).rejects.toThrow('Radio');
    native.write.mockResolvedValue(undefined);
    native.read.mockImplementation(async (_id, _service, uuid) => {
      if (uuid === CHARACTERISTIC_UUIDS.SHIPPING_REPORT_DATA) throw new Error('Characteristic not found');
      return status();
    });
    expect(await readCapacitorShippingReport('missing-data', () => true)).toBeNull();
  });
});
