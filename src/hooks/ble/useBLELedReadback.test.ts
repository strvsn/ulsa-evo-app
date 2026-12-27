import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { IBLEAdapter } from '../../services/ble';
import { useBLELedBrightnessControl } from './useBLELedBrightnessControl';
import { useBLELedWindReactiveControl } from './useBLELedWindReactiveControl';

it('checks LED readback against the normalized notch and requested setting and allows retry', async () => {
  const linked = { enabled: true, theme: 'ember' as const, result: 'ok', lastOp: 'setConfig' };
  const adapter = {
    getLedWindReactive: vi.fn().mockResolvedValue(linked),
    getLedBrightness: vi.fn().mockResolvedValue({ brightness: 16 }),
    setLedBrightness: vi.fn().mockResolvedValueOnce({ brightness: 16 }).mockResolvedValue({ brightness: 255 }),
    setLedWindReactive: vi.fn().mockResolvedValueOnce({ ...linked, theme: 'aurora' })
      .mockResolvedValueOnce({ ...linked, enabled: false })
      .mockResolvedValueOnce({ ...linked, lastOp: 'read' }).mockResolvedValue(linked),
  };
  const options = {
    adapterRef: { current: adapter as unknown as IBLEAdapter },
    connectionState: 'connected' as const, setError: vi.fn(),
    setLedBrightnessBusy: vi.fn(), updateLedBrightnessStatus: vi.fn(),
  };
  const { result } = renderHook(() => ({
    ...useBLELedBrightnessControl(options), ...useBLELedWindReactiveControl(options),
  }));
  await act(async () => result.current.refreshLedBrightness());
  expect(adapter.setLedBrightness).not.toHaveBeenCalled();
  expect(adapter.setLedWindReactive).not.toHaveBeenCalled();
  await act(async () => result.current.setLedBrightness(255));
  expect(options.setError).toHaveBeenLastCalledWith(expect.stringContaining('明るさが指定と異なります'));
  expect(options.updateLedBrightnessStatus).toHaveBeenLastCalledWith({ brightness: 16 });
  await act(async () => result.current.setLedBrightness(254));
  expect(options.setError).toHaveBeenLastCalledWith(null);

  for (let i = 0; i < 3; ++i) {
    await act(async () => result.current.setLedWindReactive(linked));
    expect(options.setError).toHaveBeenLastCalledWith(expect.stringContaining('風速連動設定が指定と異なります'));
    expect(result.current.ledWindReactiveBusy).toBe(false);
  }
  await act(async () => result.current.setLedWindReactive(linked));
  expect(options.setError).toHaveBeenLastCalledWith(null);
});
