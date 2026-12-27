import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { startConnectedRssiPolling } from '../hooks/ble/connectedRssiPolling';
import BLESignalStrength from './BLESignalStrength';
import { getBLESignalStrengthLevel } from './bleSignalStrengthUtils';

describe('BLESignalStrength', () => {
  it('maps the shared RSSI value to four familiar signal bars', () => {
    expect(getBLESignalStrengthLevel(undefined)).toBe(0);
    expect(getBLESignalStrengthLevel(-92)).toBe(1);
    expect(getBLESignalStrengthLevel(-80)).toBe(2);
    expect(getBLESignalStrengthLevel(-67)).toBe(3);
    expect(getBLESignalStrengthLevel(-55)).toBe(4);
  });

  it('updates the same indicator as RSSI crosses each threshold in both directions', async () => {
    vi.useFakeTimers();
    const values = [-81, -80, -68, -67, -56, -55, -35, -56, -68, -81];
    const { rerender } = render(<BLESignalStrength />);
    const icon = screen.getByRole('img');
    const stop = startConnectedRssiPolling(
      async () => values.shift() ?? null,
      rssi => rerender(<BLESignalStrength rssi={rssi} />),
    );
    try {
      for (const [i, level] of [1, 2, 2, 3, 3, 4, 4, 3, 2, 1].entries()) {
        await act(async () => { await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 5000); });
        expect(icon.querySelectorAll('[data-active="true"]')).toHaveLength(level);
      }
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('exposes a textual equivalent without displaying a dBm value', () => {
    render(<BLESignalStrength rssi={-62} />);

    const indicator = screen.getByLabelText('BLE電波強度: 良好');
    expect(indicator).toHaveAttribute('data-level', '3');
    expect(indicator.querySelectorAll('[data-active="true"]')).toHaveLength(3);
    expect(indicator).not.toHaveTextContent('dBm');
  });

  it('marks Web Bluetooth RSSI as unavailable instead of implying a pending live read', () => {
    render(<BLESignalStrength unavailable />);

    const indicator = screen.getByLabelText('BLE電波強度: ブラウザーでは取得不可');
    expect(indicator).toHaveAttribute('data-level', '0');
    expect(indicator).toHaveAttribute('data-available', 'false');
  });
});
