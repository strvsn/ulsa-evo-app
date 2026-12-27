import { describe, expect, it, vi } from 'vitest';
import { readWebUsb, usbErrorMessage } from './transport';

const callbacks = (controller: AbortController) => ({ signal: controller.signal, ready: vi.fn(), receive: vi.fn() });

describe('receive-only transport', () => {
  it('filters for the C3 native port, releases the lock on EOF and never sends anything', async () => {
    const port = {
      open: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
      readable: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('one\ntwo\n')); c.close(); } }),
    };
    const api = { requestPort: vi.fn(async () => port) };
    const options = callbacks(new AbortController());
    await readWebUsb(api, options);
    expect(api.requestPort).toHaveBeenCalledWith({ filters: [{ usbVendorId: 0x303a, usbProductId: 0x1001 }] });
    expect(port.open).toHaveBeenCalledWith({ baudRate: 115200, bufferSize: 8192 });
    expect(options.ready).toHaveBeenCalledOnce();
    expect(options.receive).toHaveBeenCalledWith('one\ntwo\n');
    expect(port.readable.locked).toBe(false);
    expect(port.close).toHaveBeenCalledOnce();
  });
  it('cancels a pending read and closes even after removal or a missing stream', async () => {
    const stop = new AbortController();
    const cancel = vi.fn();
    const ready = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const port = { open: vi.fn(), close: vi.fn(), readable: stream as ReadableStream<Uint8Array> | null };
    const api = { requestPort: async () => port };
    const task = readWebUsb(api, { ...callbacks(stop), ready: ready.resolve });
    await ready.promise;
    stop.abort();
    await task;
    expect(cancel).toHaveBeenCalledOnce();
    expect(port.close).toHaveBeenCalledOnce();
    port.readable = null;
    await expect(readWebUsb(api, callbacks(new AbortController()))).rejects.toThrow('unreadable');
    expect(port.close).toHaveBeenCalledTimes(2);
  });
  it('does not open a stale picker selection', async () => {
    const stop = new AbortController();
    const port = { open: vi.fn(), close: vi.fn(), readable: null };
    const task = readWebUsb({ requestPort: async () => port }, callbacks(stop));
    stop.abort();
    await task;
    expect(port.open).not.toHaveBeenCalled();
    expect(usbErrorMessage(new DOMException('cancelled', 'NotFoundError'))).toBe('');
  });
});
