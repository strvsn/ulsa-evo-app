import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirmwareUpdateNotice } from '../../components/FirmwareUpdateNotice';
import type { UseBLEReturn } from '../../hooks/useBLE';
import { useAppUpdateNotice } from '../../hooks/useAppUpdateNotice';
import { parseBLECapabilitiesStatus } from '../../services/ble/bleDataParser';
import { DashboardUpdateNotices } from './DashboardUpdateNotices';
import type { WiredUnit } from './featureUpdates';

vi.mock('../../hooks/useAppUpdateNotice', () => ({ useAppUpdateNotice: vi.fn() }));
const app = vi.mocked(useAppUpdateNotice);
const caps = parseBLECapabilitiesStatus(new DataView(Uint8Array.from([1, 255, 255, 14, 10, 5, 63, 1]).buffer));
const ble = {
  connectionState: 'connected', dataState: 'live', connectionSession: 1,
  deviceInfo: { modelNumber: 'ULSA EVO', firmwareRevision: '1.0.3', softwareRevision: 'r12.g26ae749b.demo' },
  capabilitiesStatus: { ...caps, shippingReport: true, interfaceRevision: 15 },
  stm32FirmwareVersion: { protocolVersion: 2, readOk: true, detected: true, i2cClientPresent: true,
    localError: 0, regVersion: 0x10 },
} as UseBLEReturn;
const usb: WiredUnit = { supported: true, active: false, connected: false };
const idle = { ...ble, connectionState: 'disconnected' as const };
const props = { ble, usb, nfcAvailable: true, firmwareNotices: null, defer: false, onOpenUpdate: vi.fn() };
const previous = { ...ble, capabilitiesStatus: caps,
  stm32FirmwareVersion: { ...ble.stm32FirmwareVersion!, regVersion: 0x0b } };

const firmwareNotices = {
  esp32: { state: 'available' as const, installedVersion: '1.0.3', availableVersion: '1.0.3', installedRevision: 12, availableRevision: 13 },
  stm32: { state: 'unknown' as const, installedVersion: '1.0.1', availableVersion: null, unknownReason: 'target' as const },
};

describe('DashboardUpdateNotices', () => {
  beforeEach(() => {
    app.mockReset().mockReturnValue(null);
    props.onOpenUpdate.mockReset();
  });

  it('shows the action for a newer revision of the same version and defers during recording', () => {
    const { rerender } = render(<DashboardUpdateNotices {...props} firmwareNotices={firmwareNotices} defer />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(app).toHaveBeenLastCalledWith(true);
    rerender(<DashboardUpdateNotices {...props} firmwareNotices={firmwareNotices} />);
    expect(screen.getByRole('status')).toHaveTextContent('ESP32 v1.0.3 (r13)');
    expect(props.onOpenUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'FW更新を開く' }));
    expect(props.onOpenUpdate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} firmwareNotices={firmwareNotices} defer />);
    expect(screen.queryByRole('button', { name: 'FW更新を開く' })).toBeNull();
  });

  it('shows a startup update without a device, permits postponing and allows reopening', () => {
    const release = { state: 'available' as const, installedVersion: '1.2.1', availableVersion: '1.3.0' };
    app.mockReturnValue(release);
    const { rerender } = render(<DashboardUpdateNotices {...props} ble={idle} />);
    expect(screen.getByRole('dialog', { name: /EVO APPを更新/ })).toHaveTextContent('Web版 v1.3.0');
    fireEvent.click(screen.getByText('あとで'));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '更新のお知らせ' }));
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    app.mockReturnValue({ ...release, releaseId: 'other' });
    rerender(<DashboardUpdateNotices {...props} ble={idle} />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows neither an update prompt nor a gap for a current or unconfirmed app and current device', () => {
    for (const state of ['current', 'unknown'] as const) {
      app.mockReturnValue({ state, installedVersion: '1.3.0', availableVersion: null });
      const { container, unmount } = render(<DashboardUpdateNotices {...props} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('lists both processors, USB and NFC on a confirmed earlier Demo even offline, without claiming a public release', () => {
    const { rerender } = render(<DashboardUpdateNotices {...props} ble={previous} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('出荷成績書の読み取りESP32・STM32');
    expect(dialog).toHaveTextContent('USBでの計測・記録');
    expect(dialog).toHaveTextContent('NFCタグによる本体の指定');
    expect(dialog).not.toHaveTextContent('配信中の更新');
    fireEvent.click(screen.getByText('あとで'));
    rerender(<DashboardUpdateNotices {...props} ble={previous} firmwareNotices={firmwareNotices} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={{ ...previous, connectionSession: 2 }} nfcAvailable={false}
      usb={{ ...usb, supported: false }} />);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/USB|NFC/);
  });

  it('combines app and firmware prompts, ignores unconfirmed STM32 reads and never reloads native clients', () => {
    app.mockReturnValue({ state: 'published-in-jp', installedVersion: '1.2.1', availableVersion: '1.3.0',
      actionUrl: 'https://apps.apple.com/jp/app/id6787422799' });
    render(<DashboardUpdateNotices {...props} ble={{ ...previous,
      stm32FirmwareVersion: { ...previous.stm32FirmwareVersion, readOk: false } }} />);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveTextContent('出荷成績書の読み取りESP32');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('STM32');
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://apps.apple.com/jp/app/id6787422799');
    expect(screen.queryByText('再読み込みして確認')).toBeNull();
  });

  it('distinguishes STM32-only, unsupported updates, SD settings and time zones from missing hardware', () => {
    const { rerender } = render(<DashboardUpdateNotices {...props}
      ble={{ ...ble, stm32FirmwareVersion: previous.stm32FirmwareVersion }} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('出荷成績書の読み取りSTM32');
    rerender(<DashboardUpdateNotices {...props} ble={{ ...previous, capabilitiesStatus: { ...caps,
      interfaceRevision: 12, ledWindReactive: false, stm32UpdateControl: false, cardLogSettings: false,
      timezoneConfig: false, i2cConfigControl: false } }} />);
    const dialog = screen.getByRole('dialog');
    for (const text of ['先にESP32を更新', 'SDカードの記録間隔', 'タイムゾーン', 'LED表示', '本体の計測設定']) {
      expect(dialog).toHaveTextContent(text);
    }
    rerender(<DashboardUpdateNotices {...props} ble={{ ...ble, capabilitiesStatus: { ...ble.capabilitiesStatus!,
      cardLogControl: false, cardLogSettings: false, currentTime: false, timezoneConfig: false } }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not classify an unavailable interface, waiting session, unknown product or missing serial as outdated', () => {
    for (const state of [
      { ...ble, capabilitiesStatus: null },
      { ...ble, capabilitiesStatus: { ...caps, protocolVersion: 99 } },
      { ...previous, dataState: 'waiting' as const },
      { ...previous, deviceInfo: { ...previous.deviceInfo!, modelNumber: 'other' } },
      { ...ble, capabilitiesStatus: { ...caps, shippingReport: true, interfaceRevision: 15 } },
    ]) {
      const { container, unmount } = render(<DashboardUpdateNotices {...props} ble={state} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('offers an explicit USB update after closing, with a persistent non-blocking alternative', () => {
    const old = { ...usb, deviceId: 'usb:1', updateRequired: true };
    const { rerender } = render(<DashboardUpdateNotices {...props} ble={idle} usb={old} defer />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} usb={old} />);
    const dialog = screen.getByRole('dialog', { name: 'USB計測には本体の更新が必要です' });
    expect(dialog).toHaveTextContent('ESP32');
    expect(dialog).toHaveTextContent('BLEで計測できます');
    expect(dialog).not.toHaveTextContent(/旧形式|旧型式|配信中|自動更新/);
    expect(props.onOpenUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'あとで' }));
    expect(props.onOpenUpdate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'USB計測に必要な更新' }));
    fireEvent.click(screen.getByRole('button', { name: 'FW更新を開く' }));
    expect(props.onOpenUpdate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} usb={{ ...old, deviceId: 'usb:2' }} />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    rerender(<DashboardUpdateNotices {...props} ble={ble} usb={old} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} usb={{ ...old, supported: false }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the ordinary USB path and does not infer outdated firmware from silence', () => {
    const { rerender } = render(<DashboardUpdateNotices {...props} ble={idle} usb={{ ...usb, active: true, connected: true }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={idle} usb={{ ...usb, noMeasurement: true }} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('バージョンは確認できていません');
    expect(screen.queryByText('FW更新を開く')).toBeNull();
  });

  it('never interrupts a transfer, portal session or USB selection, and shows the prompt afterwards', () => {
    const { rerender } = render(<DashboardUpdateNotices {...props} ble={{ ...previous, otaControlBusy: true }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={{ ...previous,
      stm32UpdateControlStatus: { ...previous.stm32UpdateControlStatus!, portalActive: true } }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={previous} usb={{ ...usb, active: true }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<DashboardUpdateNotices {...props} ble={previous} />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows current and unconfirmed firmware distinctly in settings', () => {
    render(<FirmwareUpdateNotice notices={{ ...firmwareNotices, esp32: { ...firmwareNotices.esp32, state: 'current' } }} showStatus />);
    expect(screen.getByRole('list', { name: '本体の更新確認結果' })).toHaveTextContent('ESP32 更新不要');
    expect(screen.getByText(/公開版の対象製品か確認できません/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('labels STM32 results as applying to production units', () => {
    const stm32 = { state: 'current' as const, installedVersion: '1.0.1', installedRevision: 9, availableVersion: null };
    render(<FirmwareUpdateNotice notices={{ ...firmwareNotices, stm32 }} showStatus />);
    expect(screen.getByRole('list', { name: '本体の更新確認結果' })).toHaveTextContent('STM32（量産品向け） 更新不要');
  });
});
