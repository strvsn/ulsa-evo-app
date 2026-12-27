import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UseBLEReturn } from '../../hooks/useBLE';
import { DashboardConnectionDetails, DashboardConnectionStatus } from './DashboardConnectionStatus';

const ble = {
  connectionState: 'scanning',
  dataState: 'idle',
  connectedDevice: null,
  deviceInfo: null,
  platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
  sensorData: null,
} as UseBLEReturn;

describe('DashboardConnectionStatus', () => {
  it('keeps the diagnostic preview and copy action in the details panel', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      render(<DashboardConnectionDetails routeNotice={null} ble={{ ...ble, connectionState: 'disconnected',
        linkStatus: { missing: [], action: '', result: '',
          history: [{ kind: 'disconnect', at: 1000, message: '接続終了', detail: '切断情報 / OS -11' }] } }} />);
      fireEvent.click(screen.getByText('通信の詳細'));
      fireEvent.click(screen.getByText('診断内容を確認'));
      const copy = screen.getByText('診断内容をコピー');
      await screen.findByText(/切断 OS -11/);
      fireEvent.click(copy);
      expect(await screen.findByText('コピーしました')).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('切断 OS -11'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('contains the retry status in the connection card without an inline message', () => {
    render(<DashboardConnectionStatus ble={{ ...ble, recoveryPending: true, recoveryNotice: '詳細な再試行ログ' }}
      routeNotice={null} onStatusClick={vi.fn()} onOpenNfcSettings={vi.fn()} />);
    expect(document.querySelector('.status-card')).toHaveTextContent('再接続中');
    expect(screen.queryByText('詳細な再試行ログ')).toBeNull();
    expect(document.querySelector('.link-notice')).toBeNull();
  });

  it('uses the dashboard notice action style for cancellation and dismissal', () => {
    const cancelRecovery = vi.fn();
    const props = { routeNotice: null, onStatusClick: vi.fn(), onOpenNfcSettings: vi.fn() };
    const { rerender } = render(<DashboardConnectionDetails {...props}
      ble={{ ...ble, recoveryPending: true, recoveryNotice: '再接続中', cancelRecovery }} />);
    const cancel = screen.getByRole('button', { name: '中止' });
    expect(cancel).toHaveClass('app-update-notice-action');
    fireEvent.click(cancel);
    expect(cancelRecovery).toHaveBeenCalledOnce();
    rerender(<DashboardConnectionDetails {...props} ble={{ ...ble, connectionState: 'connected',
      linkStatus: { missing: [], action: '', result: '再接続しました',
        history: [{ kind: 'info', at: 1, message: '再接続しました', detail: '' }] } }} />);
    const dismiss = screen.getByRole('button', { name: '閉じる' });
    expect(dismiss).toHaveClass('app-update-notice-action');
    fireEvent.click(dismiss);
    expect(screen.queryByText('再接続しました')).toBeNull();
  });

  it('keeps an NFC route inside the existing connection card and opens NFC settings', () => {
    const onStatusClick = vi.fn();
    const onOpenNfcSettings = vi.fn();
    const props = { ble, onStatusClick, onOpenNfcSettings };
    const { rerender } = render(<DashboardConnectionStatus {...props} routeNotice={{
      routingId: '1a2b3c4d5e6f', message: 'NFCで指定された本体を探しています', tone: 'progress',
    }} />);

    expect(document.querySelectorAll('ion-card.status-card')).toHaveLength(1);
    expect(screen.getByText('NFC')).toBeInTheDocument();
    expect(screen.getByText('指定SN: 1A2B3C-4D5E6F')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('NFCで指定された本体を探しています');
    expect(document.querySelectorAll('.status-subtitle > span')).toHaveLength(1);
    expect(screen.queryByTestId('nfc-route-notice')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('NFC'));
    expect(onOpenNfcSettings).toHaveBeenCalledOnce();
    expect(onStatusClick).not.toHaveBeenCalled();

    rerender(<DashboardConnectionStatus {...props} routeNotice={null} />);
    expect(screen.queryByText('NFC')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('BLEデバイス'));
    expect(onStatusClick).toHaveBeenCalledOnce();
  });

  it('shows NFC failure as an alert within that same card', () => {
    render(<DashboardConnectionStatus ble={{ ...ble, connectionState: 'disconnected' }}
      routeNotice={{ routingId: '1a2b3c4d5e6f', message: 'NFCで指定した本体が見つかりません', tone: 'error' }}
      onStatusClick={vi.fn()} onOpenNfcSettings={vi.fn()} />);
    expect(screen.getByText('要確認')).toBeInTheDocument();
    expect(screen.getByText('指定SN: 1A2B3C-4D5E6F')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('NFCで指定した本体が見つかりません');
    expect(document.querySelectorAll('.status-subtitle > span')).toHaveLength(1);
    expect(document.querySelectorAll('ion-card.status-card')).toHaveLength(1);
  });
});

it('points to the actual connection control after recovery fails', () => {
  const props = { ble: { ...ble, connectionState: 'disconnected' as const, recoveryPending: false,
    recoveryNotice: '自動再接続できませんでした。' }, onStatusClick: vi.fn(), onOpenNfcSettings: vi.fn() };
  const { rerender } = render(<DashboardConnectionDetails {...props} routeNotice={null} />);
  expect(screen.getByText(/「本体に接続」から選び直して/)).toBeInTheDocument();
  rerender(<DashboardConnectionDetails {...props} routeNotice={{
    routingId: '1a2b3c4d5e6f', message: '未接続', tone: 'error',
  }} />);
  expect(screen.getByText(/設定の「NFC」で接続先/)).toBeInTheDocument();
  expect(screen.queryByText(/「本体に接続」から選び直して/)).toBeNull();
});

import { diagnosis } from './diagnosis';
it('builds an allowlisted diagnostic without serials, native messages or timestamps', () => {
  const output = diagnosis({ action: 'abc-secret', missing: ['windSpeed'], result: 'abc-secret',
    history: [{ kind: 'info', message: 'abc-secret', at: 1800000000000, detail: 'GAP 0x208 / 間隔 20ms / 監視 500ms' },
      { kind: 'disconnect', detail: 'abc-secret / OS -11', at: 1799999998000, message: 'abc-secret' }] }, true);
  expect(output).toContain('2秒前 切断 OS -11');
  expect(output).toContain('GAP 0x208');
  expect(output).not.toMatch(/abc-secret|1800000000000/);
});
