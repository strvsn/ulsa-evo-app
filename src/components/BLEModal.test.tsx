import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import BLEModal from './BLEModal';
import { recordPerfEvent } from '../utils/renderPerfDiagnostics';

const modalLifecycle = vi.hoisted(() => ({ didDismiss: undefined as undefined | (() => void) }));

vi.mock('@ionic/react', async () => {
  const actual = await vi.importActual<typeof import('@ionic/react')>('@ionic/react');
  type MockIonModalProps = {
    isOpen?: boolean;
    onDidDismiss?: () => void;
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
  };
  return {
    ...actual,
    IonModal: ({ isOpen, onDidDismiss, children, className, style }: MockIonModalProps) => {
      modalLifecycle.didDismiss = onDidDismiss;
      return isOpen ? <div className={className} style={style}>{children}</div> : null;
    },
  };
});

vi.mock('../utils/renderPerfDiagnostics', () => ({
  recordPerfEvent: vi.fn(),
}));

const noop = vi.fn();

const createBLEModalProps = (
  overrides: Partial<ComponentProps<typeof BLEModal>> = {}
): ComponentProps<typeof BLEModal> => ({
  isOpen: false,
  onDismiss: noop,
  connectionState: 'connected',
  dataState: 'live',
  connectedDevice: { deviceId: 'device-a', name: 'ULSA EVO #1', nodeId: 1 },
  availableDevices: [],
  identifyingDeviceId: null,
  error: null,
  isSupported: true,
  platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
  onScanAndConnect: noop,
  onConnectToDevice: noop,
  onIdentifyDevice: noop,
  onDisconnect: noop,
  onClearError: noop,
  ...overrides,
});

describe('BLEModal', () => {
  it('renders one independent card per device, including duplicate Node IDs, above the fixed rescan footer', () => {
    const devices = ['a', 'b', 'c'].map((id) => ({ deviceId: id, name: 'ULSA EVO #7', nodeId: 7, rssi: -60 }));
    const onConnectToDevice = vi.fn();
    render(<BLEModal {...createBLEModalProps({ isOpen: true, connectionState: 'disconnected',
      connectedDevice: null, availableDevices: devices, onConnectToDevice })} />);
    const cards = document.querySelectorAll('ion-card.ble-device-card');
    expect(cards).toHaveLength(3);
    expect(screen.getByText('検出デバイス · 3台')).toBeInTheDocument();
    for (const [index, card] of Array.from(cards).entries()) {
      expect(card).toHaveAttribute('data-device-id', devices[index].deviceId);
      fireEvent.click(card.querySelector('.ble-device-connect-button')!);
      expect(onConnectToDevice).toHaveBeenLastCalledWith(devices[index]);
    }
    expect(screen.getByText('再検索').closest('ion-footer')).not.toBeNull();
    expect(screen.getByText('再検索').closest('ion-content')).toBeNull();
  });

  it('explains the Web Bluetooth serial limitation only for missing serials', () => {
    const web = createBLEModalProps({ isOpen: true,
      platformInfo: { platform: 'web', adapterType: 'WebBluetooth', isSupported: true } });
    const view = render(<BLEModal {...web} />);
    expect(screen.getByText('SN: Web版では取得できません')).toBeInTheDocument();
    view.rerender(<BLEModal {...web} productSerial="1a2b3c4d5e6f" />);
    expect(screen.getByText('SN: 1A2B3C-4D5E6F')).toBeInTheDocument();
    view.rerender(<BLEModal {...createBLEModalProps({ isOpen: true })} />);
    expect(screen.getByText('SN: 未取得')).toBeInTheDocument();
  });

  it('shows advertised SN, or the local BLE ID only until SN is available', () => {
    render(<BLEModal {...createBLEModalProps({
      isOpen: true, connectionState: 'disconnected', connectedDevice: null,
      availableDevices: [
        { deviceId: 'opaque-ios-uuid', name: 'ULSA EVO #7', nodeId: 7, routingId: '1a2b3c4d5e6f' },
        { deviceId: 'legacy-local-id', name: 'ULSA EVO #8', nodeId: 8 },
      ],
    })} />);
    expect(screen.getByText('SN: 1A2B3C-4D5E6F')).toBeInTheDocument();
    expect(screen.getByText('端末内ID（SN未取得）: legacy-local-id')).toBeInTheDocument();
    expect(screen.queryByText('opaque-ios-uuid')).not.toBeInTheDocument();
  });

  it('dismisses from the close button rendered inside the modal header', () => {
    const onDismiss = vi.fn();

    render(<BLEModal {...createBLEModalProps({ isOpen: true, onDismiss })} />);

    fireEvent.click(screen.getByTestId('ble-modal-close'));

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ble-modal-close').closest('.ble-modal')).not.toBeNull();
  });

  it('does not attach a delayed dismiss callback that could close a newer BLE dialog', () => {
    const onDismiss = vi.fn();
    const props = createBLEModalProps({ isOpen: true, onDismiss });
    const { rerender } = render(<BLEModal {...props} />);
    expect(modalLifecycle.didDismiss).toBeUndefined();
    rerender(<BLEModal {...props} isOpen={false} />);
    expect(modalLifecycle.didDismiss).toBeUndefined();
    rerender(<BLEModal {...props} isOpen={true} />);
    expect(modalLifecycle.didDismiss).toBeUndefined();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.getByText('BLE接続')).toBeInTheDocument();
  });

  it('keeps connection controls blocked and offers an explicit disconnect retry after an uncertain stop', () => {
    const onDisconnect = vi.fn();
    render(<BLEModal {...createBLEModalProps({
      isOpen: true, connectionState: 'uncertain', dataState: 'idle', connectedDevice: null,
      onDisconnect,
    })} />);
    expect(screen.getByRole('status', { name: 'BLE接続状態' })).toHaveTextContent('接続状態を確認できません');
    expect(screen.getByText('検索中…').closest('ion-button'))
      .toHaveAttribute('data-control-interaction', 'disabled');
    fireEvent.click(screen.getByText('切断を再試行'));
    expect(onDisconnect).toHaveBeenCalledOnce();
  });

  it('renders separate connect and identify buttons without nested interactive controls', () => {
    const onConnectToDevice = vi.fn();
    const onIdentifyDevice = vi.fn();
    const device = { deviceId: 'device-a', name: 'ULSA EVO #1', nodeId: 1, rssi: -55 };

    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'disconnected',
          dataState: 'idle',
          connectedDevice: null,
          availableDevices: [device],
          onConnectToDevice,
          onIdentifyDevice,
        })}
      />
    );

    const connectButton = screen.getByRole('button', { name: 'ULSA EVO #1 に接続' });
    const identifyButton = screen.getByRole('button', { name: 'ULSA EVO #1 のLEDを点滅してさがす' });

    expect(connectButton.closest('ion-item[button]')).toBeNull();
    expect(identifyButton.closest('ion-item[button]')).toBeNull();
    expect(connectButton.contains(identifyButton)).toBe(false);
    expect(identifyButton).toHaveTextContent('LEDを点滅してさがす');
    expect(screen.getByText('再検索').closest('ion-button')).toHaveClass('ble-rescan-button');

    fireEvent.click(identifyButton);

    expect(onIdentifyDevice).toHaveBeenCalledWith(device);
    expect(onConnectToDevice).not.toHaveBeenCalled();

    connectButton.click();

    expect(onConnectToDevice).toHaveBeenCalledWith(device);
    expect(screen.getByLabelText('BLE電波強度: 非常に良好')).toBeInTheDocument();
    expect(screen.queryByText(/RSSI:/)).not.toBeInTheDocument();
  });

  it('keeps the light button available while scanning detected devices', () => {
    const onConnectToDevice = vi.fn();
    const onIdentifyDevice = vi.fn();
    const device = { deviceId: 'device-a', name: 'ULSA EVO #1', nodeId: 1, rssi: -55 };

    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'scanning',
          dataState: 'idle',
          connectedDevice: null,
          availableDevices: [device],
          onConnectToDevice,
          onIdentifyDevice,
        })}
      />
    );

    expect(screen.getByText('デバイスを検索中...')).toBeInTheDocument();
    expect(screen.queryByText('デバイスを選択中...')).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'ULSA EVO #1 に接続' })).toBeEnabled();
    expect(screen.getByLabelText('ULSA EVO #1 のLEDを点滅してさがす')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('ULSA EVO #1 のLEDを点滅してさがす'));
    screen.getByRole('button', { name: 'ULSA EVO #1 に接続' }).click();

    expect(onIdentifyDevice).toHaveBeenCalledWith(device);
    expect(onConnectToDevice).toHaveBeenCalledWith(device);
  });

  it('makes each time-separated native discovery selectable without choosing any automatically', () => {
    const onConnectToDevice = vi.fn();
    const props = createBLEModalProps({ isOpen: true, connectionState: 'scanning',
      dataState: 'idle', connectedDevice: null, isContinuousNativeScanActive: true,
      onConnectToDevice });
    const { rerender } = render(<BLEModal {...props} />);
    const devices = ['a', 'b', 'c'].map((id) => ({ deviceId: id,
      name: 'ULSA EVO #7', nodeId: 7, rssi: -60 }));

    for (let count = 1; count <= devices.length; count++) {
      rerender(<BLEModal {...props} availableDevices={devices.slice(0, count)} />);
      expect(screen.getAllByRole('button', { name: 'ULSA EVO #7 に接続' })).toHaveLength(count);
      for (const button of screen.getAllByRole('button', { name: 'ULSA EVO #7 に接続' })) {
        expect(button).toBeEnabled();
      }
      expect(onConnectToDevice).not.toHaveBeenCalled();
      expect(screen.getByText('ULSAを捜索中...')).toBeInTheDocument();
      expect(screen.getByText('検索中…').closest('ion-button'))
        .toHaveAttribute('data-control-interaction', 'disabled');
    }
    expect(Array.from(document.querySelectorAll('.ble-device-card'))
      .map((card) => card.getAttribute('data-device-id'))).toEqual(['a', 'b', 'c']);
    fireEvent.click(screen.getAllByRole('button', { name: 'ULSA EVO #7 に接続' })[1]);
    expect(onConnectToDevice).toHaveBeenCalledOnce();
    expect(onConnectToDevice).toHaveBeenCalledWith(devices[1]);
  });

  it('keeps all native connect and identify buttons disabled during connection', () => {
    const onConnectToDevice = vi.fn();
    const onIdentifyDevice = vi.fn();
    const devices = ['a', 'b'].map((id, index) => ({ deviceId: id,
      name: `ULSA EVO #${index + 1}`, nodeId: index + 1 }));
    render(<BLEModal {...createBLEModalProps({ isOpen: true, connectionState: 'connecting',
      connectedDevice: null, availableDevices: devices, onConnectToDevice, onIdentifyDevice })} />);
    for (const device of devices) {
      const connect = screen.getByRole('button', { name: `${device.name} に接続` });
      const identify = screen.getByRole('button', { name: `${device.name} のLEDを点滅してさがす` });
      expect(connect).toBeDisabled();
      expect(identify).toBeDisabled();
      fireEvent.click(connect);
      fireEvent.click(identify);
    }
    expect(onConnectToDevice).not.toHaveBeenCalled();
    expect(onIdentifyDevice).not.toHaveBeenCalled();
  });

  it('does not enable retained cards while the Web Bluetooth chooser is scanning', () => {
    const onConnectToDevice = vi.fn();
    const device = { deviceId: 'device-a', name: 'ULSA EVO #1' };
    render(<BLEModal {...createBLEModalProps({ isOpen: true, connectionState: 'scanning',
      connectedDevice: null, availableDevices: [device], onConnectToDevice,
      platformInfo: { platform: 'web', adapterType: 'WebBluetooth', isSupported: true } })} />);
    const connect = screen.getByRole('button', { name: 'ULSA EVO #1 に接続' });
    expect(connect).toBeDisabled();
    fireEvent.click(connect);
    expect(onConnectToDevice).not.toHaveBeenCalled();
  });

  it('shows a clockwise estimate after identify is pressed and keeps waiting if BLE has not finished', () => {
    vi.useFakeTimers();
    try {
      const device = { deviceId: 'device-a', name: 'ULSA EVO #1', nodeId: 1, rssi: -55 };
      const props = createBLEModalProps({
        isOpen: true,
        connectionState: 'disconnected',
        dataState: 'idle',
        connectedDevice: null,
        availableDevices: [device],
      });
      const { rerender } = render(<BLEModal {...props} />);

      fireEvent.click(screen.getByRole('button', { name: 'ULSA EVO #1 のLEDを点滅してさがす' }));
      const estimatingButton = screen.getByRole('button', { name: 'ULSA EVO #1 のLED点滅を準備中…' });
      expect(estimatingButton).toBeDisabled();
      expect(estimatingButton.querySelector('.ble-identify-progress path')).toHaveAttribute('pathLength', '100');

      rerender(<BLEModal {...props} identifyingDeviceId="device-a" />);
      act(() => vi.advanceTimersByTime(4000));
      expect(screen.getByRole('button', { name: 'ULSA EVO #1 の通信中…' })).toBeDisabled();

      rerender(<BLEModal {...props} identifyingDeviceId={null} />);
      expect(screen.getByRole('button', { name: 'ULSA EVO #1 のLEDをご確認ください' })).toBeDisabled();
      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByRole('button', { name: 'ULSA EVO #1 のLEDを点滅してさがす' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces Japanese scan and connection states as a polite live status', () => {
    const props = createBLEModalProps({
      isOpen: true,
      connectionState: 'scanning',
      dataState: 'idle',
      connectedDevice: null,
    });
    const { rerender } = render(<BLEModal {...props} />);

    const scanningStatus = screen.getByRole('status', { name: 'BLE接続状態' });
    expect(scanningStatus).toHaveAttribute('aria-live', 'polite');
    expect(scanningStatus).toHaveAttribute('aria-atomic', 'true');
    expect(scanningStatus).toHaveTextContent('デバイスを検索中...');

    rerender(<BLEModal {...props} connectionState="connecting" />);

    expect(screen.getByRole('status', { name: 'BLE接続状態' })).toHaveTextContent('接続中...');
  });

  it('announces unsupported BLE and connection errors as alerts', () => {
    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'disconnected',
          dataState: 'idle',
          connectedDevice: null,
          isSupported: false,
          error: 'BLEの利用を許可してください',
        })}
      />
    );

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('BLEの利用を許可してください');
    expect(screen.getByLabelText('接続エラーを閉じる')).toBeInTheDocument();
  });

  it('keeps searching natively after an ordinary no-device result without requiring another button press', () => {
    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'disconnected',
          dataState: 'idle',
          connectedDevice: null,
          error: 'ULSAデバイスが見つかりませんでした',
          isContinuousNativeScanActive: true,
        })}
      />
    );

    expect(screen.getByText('ULSAを捜索中...')).toBeInTheDocument();
    expect(screen.getByText('ULSA EVOを継続して捜索しています。電源を入れると一覧に表示されます')).toBeInTheDocument();
    expect(screen.queryByText('ULSAデバイスが見つかりませんでした')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /デバイスに接続|再検索/ })).not.toBeInTheDocument();
  });

  it('skips closed rerenders when only live BLE state props change', () => {
    const perfRecord = vi.mocked(recordPerfEvent);
    perfRecord.mockClear();
    const closedProps = createBLEModalProps();

    const { rerender } = render(<BLEModal {...closedProps} />);

    expect(perfRecord).toHaveBeenCalledWith('BLEModal.render');

    perfRecord.mockClear();
    rerender(
      <BLEModal
        {...closedProps}
        dataState="stale"
        error="temporary error"
      />
    );

    expect(perfRecord).not.toHaveBeenCalledWith('BLEModal.render');
    expect(screen.queryByText('BLE接続')).not.toBeInTheDocument();
  });

  it('shows only BLE connection controls for a connected device', () => {
    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'connected',
          dataState: 'live',
          productSerial: '1A2B3C4D5E6F',
        })}
      />
    );

    expect(screen.getByText('接続中のデバイス')).toBeInTheDocument();
    expect(screen.getByText('ULSA EVO #1')).toBeInTheDocument();
    expect(screen.getByText('SN: 1A2B3C-4D5E6F')).toBeInTheDocument();
    expect(screen.queryByText('device-a')).not.toBeInTheDocument();
    expect(screen.getByLabelText('BLE電波強度: 取得待ち')).toBeInTheDocument();
    expect(document.querySelector('.lucide-radio-tower')).toBeInTheDocument();
    expect(document.querySelector('.lucide-bluetooth')).not.toBeInTheDocument();
    expect(screen.getByText('切断')).toBeInTheDocument();
    expect(screen.queryByText('I2C設定')).not.toBeInTheDocument();
    expect(screen.queryByText('カード')).not.toBeInTheDocument();
    expect(screen.queryByText('RTC時刻')).not.toBeInTheDocument();
  });

  it('uses platform information for Web Bluetooth guidance without showing diagnostics', () => {
    render(
      <BLEModal
        {...createBLEModalProps({
          isOpen: true,
          connectionState: 'disconnected',
          dataState: 'idle',
          connectedDevice: null,
          platformInfo: {
            platform: 'web',
            adapterType: 'WebBluetooth',
            isSupported: true,
            browserName: 'Safari',
            secureContext: false,
            webBluetoothAvailable: false,
          },
        })}
      />
    );

    expect(screen.getByText('ボタンを押すと、ブラウザのデバイス選択画面が表示されます')).toBeInTheDocument();
    expect(screen.queryByText('Safari')).not.toBeInTheDocument();
    expect(screen.queryByText('HTTP')).not.toBeInTheDocument();
    expect(screen.queryByText('No Web BLE')).not.toBeInTheDocument();
  });

  it('keeps NFC tag controls out of the BLE-only connection dialog', () => {
    render(<BLEModal {...createBLEModalProps({ isOpen: true })} />);
    expect(screen.queryByText('タグの読取り')).not.toBeInTheDocument();
    expect(screen.queryByText('タグへの書込み')).not.toBeInTheDocument();
    expect(screen.queryByText(/出荷成績書/)).not.toBeInTheDocument();
  });
});
