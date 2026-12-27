import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NfcPanel, type NfcPanelProps } from './NfcPanel';

const noop = vi.fn();
const inspection = {
  currentUrl: 'https://example.test/old', recordCount: 1, writable: true,
  capacityBytes: 144, snapshotToken: 'a'.repeat(64),
};
const makeProps = (overrides: Partial<NfcPanelProps> = {}): NfcPanelProps => ({
  routingId: null,
  available: true,
  busy: false,
  message: null,
  writeEligibilityWarning: null,
  routeError: null,
  writeReady: false,
  productSerial: null,
  advertisementStatus: 'disconnected',
  writeUrl: null,
  preview: null,
  inspection: null,
  connectionState: 'disconnected',
  isBleSupported: true,
  platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
  onOpenBle: noop,
  onRead: noop,
  onInspect: noop,
  onConnect: noop,
  onDismissRoute: noop,
  onPrepareWrite: noop,
  onConfirmWrite: noop,
  ...overrides,
});

describe('NfcPanel', () => {
  it('keeps BLE and directed URLs available without a tag reader', () => {
    const { rerender } = render(<NfcPanel {...makeProps({ available: false })} />);
    expect(screen.getByText('本体にBLE接続する')).toBeEnabled();
    expect(screen.queryByText('NFCタグで接続')).toBeNull();
    rerender(<NfcPanel {...makeProps({ available: false, connectionState: 'connected', writeReady: true })} />);
    expect(screen.queryByText(/書き込むタグ|iPhone/)).toBeNull();
    rerender(<NfcPanel {...makeProps({ available: false, routingId: '1a2b3c4d5e6f' })} />);
    expect(screen.getByText('指定された本体に接続する')).toBeEnabled();
  });

  it('starts with BLE connection and keeps existing-tag inspection available before connection', () => {
    const onRead = vi.fn();
    const onInspect = vi.fn();
    const onOpenBle = vi.fn();
    render(<NfcPanel {...makeProps({ onRead, onInspect, onOpenBle, preview: inspection })} />);
    fireEvent.click(screen.getByRole('button', { name: '本体にBLE接続する' }));
    const disclosure = screen.getByText('登録済みのNFCタグを読み取る');
    expect(disclosure.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(disclosure);
    fireEvent.click(screen.getByRole('button', { name: '登録されている本体を確認' }));
    fireEvent.click(screen.getByRole('button', { name: 'NFCタグで接続' }));
    expect(onOpenBle).toHaveBeenCalledOnce();
    expect(onInspect).toHaveBeenCalledOnce();
    expect(onRead).toHaveBeenCalledOnce();
    expect(screen.getByTestId('nfc-tag-preview')).toHaveTextContent('https://example.test/old');
    expect(screen.queryByRole('button', { name: '書き込むタグの内容を確認する' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '本体にBLE接続する' })).toHaveClass('ble-settings-action-button', 'primary');
    expect(screen.queryByText(/出荷成績書/)).not.toBeInTheDocument();
  });

  it('shows validated DIS serial and advertisement match before the separate overwrite action', () => {
    const onConfirmWrite = vi.fn();
    render(<NfcPanel {...makeProps({
      connectionState: 'connected', productSerial: '1A2B3C4D5E6F',
      advertisementStatus: 'matched', writeReady: true,
      writeUrl: 'https://ulsa-evo.strvsn.net/app/open#nfc=v2-1a2b3c4d5e6f',
      inspection, onConfirmWrite,
    })} />);
    const writeSection = screen.getByText('この本体のタッチ接続タグを作る').closest('section')!;
    expect(writeSection).toHaveTextContent('1A2B3C-4D5E6F');
    expect(writeSection).toHaveTextContent('広告との照合一致');
    expect(writeSection).toHaveTextContent('nfc=v2-1a2b3c4d5e6f');
    expect(writeSection).toHaveTextContent('容量144バイト');
    expect(screen.getByRole('button', { name: '書き込むタグの内容を確認する' })).toHaveClass('ble-settings-action-button', 'outline');
    expect(screen.getByRole('button', { name: 'この本体の接続先をタグに書き込む' })).toHaveClass('ble-settings-action-button', 'primary');
    fireEvent.click(screen.getByRole('button', { name: 'この本体の接続先をタグに書き込む' }));
    expect(onConfirmWrite).toHaveBeenCalledOnce();
    expect(writeSection).not.toHaveTextContent('出荷成績書');
  });

  it('identifies missing advertisement evidence and blocks overwrite of a read-only tag', () => {
    const { rerender } = render(<NfcPanel {...makeProps({
      connectionState: 'connected', productSerial: '1A2B3C4D5E6F',
      advertisementStatus: 'unavailable', writeReady: true,
      inspection: { ...inspection, writable: null, capacityBytes: null, snapshotToken: undefined },
    })} />);
    expect(screen.getByText('広告との照合は未確認です。書込み後に接続を確かめてください。')).toBeInTheDocument();
    expect(screen.getByText('この環境では同じタグか事前照合できません。')).toBeInTheDocument();
    rerender(<NfcPanel {...makeProps({
      connectionState: 'connected', productSerial: '1A2B3C4D5E6F',
      advertisementStatus: 'mismatch', writeReady: false,
      inspection: { ...inspection, writable: false },
    })} />);
    expect(screen.getByText('不一致')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'この本体の接続先をタグに書き込む' })).toBeDisabled();
  });

  it('shows a native tag without a readable UID but disables its overwrite action', () => {
    render(<NfcPanel {...makeProps({
      connectionState: 'connected', productSerial: '1A2B3C4D5E6F',
      advertisementStatus: 'matched', writeReady: true,
      inspection: { ...inspection, snapshotToken: undefined, writeSupported: false },
    })} />);
    expect(screen.getByTestId('nfc-write-inspection')).toHaveTextContent('このアプリでは書込み不可');
    expect(screen.queryByText('この環境では同じタグか事前照合できません。')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'この本体の接続先をタグに書き込む' })).toBeDisabled();
  });

  it('keeps tag action feedback visible alongside a separate write eligibility warning', () => {
    render(<NfcPanel {...makeProps({
      connectionState: 'connected',
      message: 'タグを読み取れませんでした',
      writeEligibilityWarning: 'SNを取得できません。旧ファームウェアまたは通信エラーの可能性があります',
    })} />);
    expect(screen.getByRole('status')).toHaveTextContent('タグを読み取れませんでした');
    expect(screen.getByRole('note')).toHaveTextContent('SNを取得できません');
  });

  it('keeps a background route visible for explicit switch confirmation and cancellation', () => {
    const onConnect = vi.fn();
    const onDismissRoute = vi.fn();
    render(<NfcPanel {...makeProps({
      routingId: '1a2b3c4d5e6f', connectionState: 'connected',
      productSerial: '1234567890AB', routeError: null,
      onConnect, onDismissRoute,
    })} />);
    expect(screen.getByText('別の本体に接続中')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '接続先を切り替える' }));
    fireEvent.click(screen.getByRole('button', { name: 'NFC指定を解除する' }));
    expect(onConnect).toHaveBeenCalledOnce();
    expect(onDismissRoute).toHaveBeenCalledOnce();
  });

  it('does not call an unread connected SN a different device', () => {
    render(<NfcPanel {...makeProps({
      routingId: '1a2b3c4d5e6f', connectionState: 'connected', productSerial: null,
    })} />);
    expect(screen.getByText('接続中のSNを確認中')).toBeInTheDocument();
    expect(screen.queryByText('別の本体に接続中')).not.toBeInTheDocument();
  });

  it('does not offer manual recovery while disconnection is uncertain', () => {
    render(<NfcPanel {...makeProps({
      routingId: '1a2b3c4d5e6f', connectionState: 'uncertain',
      routeError: '本体のSN照合と切断を確認できませんでした。切断を再試行してください',
    })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('切断を再試行してください');
    expect(screen.queryByText(/手動で接続するには/)).toBeNull();
    expect(screen.getByRole('button', { name: '本体にBLE接続する' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '指定された本体に接続する' })).toBeDisabled();
  });

  it('requires clearing a pending NFC target before opening the ordinary BLE chooser', () => {
    const onOpenBle = vi.fn();
    render(<NfcPanel {...makeProps({ routingId: '1a2b3c4d5e6f', onOpenBle })} />);
    expect(screen.getByText(/手動で接続するには「NFC指定を解除する」/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '本体にBLE接続する' })).toBeDisabled();
    expect(onOpenBle).not.toHaveBeenCalled();
  });
});

it('shows the registered serial without connecting', () => {
  render(<NfcPanel {...makeProps({ preview: {
    ...inspection, currentUrl: 'https://ulsa-evo.strvsn.net/app/open#nfc=v2-1a2b3c4d5e6f',
  } })} />);
  fireEvent.click(screen.getByText('登録済みのNFCタグを読み取る'));
  expect(screen.getByText('1A2B3C-4D5E6F')).toBeVisible();
});
