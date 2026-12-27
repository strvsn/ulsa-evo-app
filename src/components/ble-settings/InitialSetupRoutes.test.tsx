import type { ComponentProps, ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InitialFirmwareSetupWizardView } from './InitialFirmwareSetupWizardView';

vi.mock('@ionic/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('@ionic/react')>(),
  IonModal: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

type Props = ComponentProps<typeof InitialFirmwareSetupWizardView>;
const webProps = (): Props => ({
  isOpen: true, defaultHideNextTime: false, initialSetupSupported: true, selectedRelease: null,
  firmwareCatalogBusy: false, firmwareDownloadBusy: false, selectedFirmwareReady: false,
  canDownloadFirmware: true, connectionFlowBusy: false, connectionPhase: 'idle', networkReady: false,
  canStartUpdateNetwork: true, transferBusy: false, uploadProgress: null, canUpload: false,
  setupComplete: false, transferComplete: false, message: null,
  autoJoinAvailable: false, requiresManualBleConnection: true,
  onReloadCatalog: vi.fn(), onCacheFirmware: vi.fn(), onStartUpdateNetwork: vi.fn(),
  onRetryInitialConnection: vi.fn(), onUpload: vi.fn(), onRetryVerification: vi.fn(), onDismiss: vi.fn(),
});

const browser = (overrides: Partial<Navigator> & Record<string, unknown> = {}) => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('crypto', { subtle: {} });
  vi.stubGlobal('navigator', {
    userAgent: 'Chrome/156.0', bluetooth: {}, language: 'ja-JP', platform: 'MacIntel', maxTouchPoints: 0,
    serial: { requestPort: vi.fn() }, usb: { requestDevice: vi.fn() }, ...overrides,
  });
};

afterEach(() => vi.unstubAllGlobals());

describe('Initial setup method selection', () => {
  it.each([
    { userAgent: 'iPhone Safari' },
    { userAgent: 'CriOS/156.0' },
    { userAgent: 'iPad Safari' },
    { userAgent: 'Macintosh Chrome/156.0', maxTouchPoints: 5 },
    { userAgent: 'Mobile Safari', userAgentData: { platform: 'iPadOS' } },
  ])('does not offer USB on Apple mobile browsers even if APIs exist: %o', (nav) => {
    browser(nav);
    render(<InitialFirmwareSetupWizardView {...webProps()} initialSetupSupported={false} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(document.body).toHaveTextContent('iOSアプリ');
    expect(document.body).not.toHaveTextContent('USB');
  });

  it('keeps the original native iOS path without requiring a method selection', () => {
    browser();
    render(<InitialFirmwareSetupWizardView {...webProps()} requiresManualBleConnection={false} />);
    expect(screen.getByRole('heading', { name: 'ULSA EVOをアプリと連携するには' })).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: /Wi-Fiで導入/ })).toBeNull();
  });

  it.each([false, true])('opens the tool in another tab without choosing a device or starting Wi-Fi (Android=%s)', android => {
    const requestPort = vi.fn();
    const requestDevice = vi.fn();
    browser({ userAgent: android ? 'Android 17 Chrome/156.0' : 'Chrome/156.0 Edg/156.0',
      serial: android ? undefined : { requestPort }, usb: android ? { requestDevice } : undefined });
    const props = webProps();
    render(<InitialFirmwareSetupWizardView {...props} />);
    const photo = screen.getByRole('img', { name: 'ULSA EVO本体' });
    expect(photo).toBeVisible();
    expect(photo).toHaveAttribute('src', '/ulsa-evo-product.png');
    expect(screen.getByRole('button', { name: /Wi-Fiで導入/ })).toBeVisible();
    const link = screen.getByRole('link', { name: /USBで書き込む/ });
    expect(link).toHaveAttribute('href', 'https://ulsa-evo.strvsn.net/firmware/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('ESP32の設定を初期化');
    expect(link.textContent?.includes('一部端末非対応')).toBe(android);
    fireEvent.click(link);
    expect(requestPort).not.toHaveBeenCalled();
    expect(requestDevice).not.toHaveBeenCalled();
    expect(props.onCacheFirmware).not.toHaveBeenCalled();
    expect(props.onStartUpdateNetwork).not.toHaveBeenCalled();
    expect(props.onUpload).not.toHaveBeenCalled();
  });

  it.each([
    { userAgent: 'Android 17 Chrome/156.0', usb: undefined },
    { userAgent: 'Chrome/156.0', serial: undefined },
    { userAgent: 'Chrome/156.0', serial: {} },
  ])('offers PC instructions when the required USB API is absent: %o', nav => {
    browser(nav);
    render(<InitialFirmwareSetupWizardView {...webProps()} />);
    expect(screen.getByRole('img', { name: 'ULSA EVO本体' })).toBeVisible();
    expect(screen.getByRole('link', { name: /対応PCでの手順/ }))
      .toHaveAttribute('href', 'https://ulsa-evo.strvsn.net/manual/app-installation/#usb-write');
    expect(screen.queryByText('USBで書き込む')).toBeNull();
  });

  it('preserves Bluetooth guidance and offers separate instructions in an unsupported browser', () => {
    browser({ userAgent: 'Firefox/120', bluetooth: undefined, serial: undefined });
    render(<InitialFirmwareSetupWizardView {...webProps()} initialSetupSupported={false} requiresManualBleConnection={false} />);
    expect(screen.getByRole('heading')).toHaveTextContent('Chrome');
    expect(screen.getByRole('link')).toHaveTextContent('対応PCでの手順');
    expect(screen.queryByRole('button', { name: /Wi-Fiで導入/ })).toBeNull();
    expect(screen.queryByText('インストールを始める')).toBeNull();
  });

  it('focuses the next unchecked condition, keeps four confirmations and remains at step 2 during Wi-Fi', () => {
    browser();
    const props = webProps();
    const view = render(<InitialFirmwareSetupWizardView {...props} />);
    const wifi = screen.getByRole('button', { name: /Wi-Fiで導入/ });
    const conditions = within(screen.getByRole('group', { name: 'デモファームウェア利用条件' })).getAllByRole('checkbox');
    expect(conditions).toHaveLength(4);
    const start = screen.getByText('インストールを始める').closest('ion-button');
    for (const condition of conditions) {
      fireEvent.click(wifi);
      expect(condition).toHaveFocus();
      expect(start).toHaveAttribute('data-control-interaction', 'disabled');
      expect(props.onCacheFirmware).not.toHaveBeenCalled();
      fireEvent.click(condition);
    }
    expect(start).toHaveAttribute('data-control-interaction', 'idle');
    fireEvent.click(screen.getByText('インストールを始める'));
    expect(props.onCacheFirmware).toHaveBeenCalledOnce();
    view.rerender(<InitialFirmwareSetupWizardView {...props} selectedFirmwareReady connectionPhase="wifi" />);
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('2本体操作');
    expect(screen.getByText('ステップ2')).toBeVisible();
    expect(screen.getByText(/ローカルネットワークへのアクセス/)).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
    view.rerender(<InitialFirmwareSetupWizardView {...props} selectedFirmwareReady networkReady />);
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('3インストール');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([{ transferBusy: true }, { transferComplete: true }, { setupComplete: true }])(
    'does not offer USB when an existing transfer is in progress or done: %o', state => {
      browser();
      render(<InitialFirmwareSetupWizardView {...webProps()} {...state} />);
      expect(screen.queryByRole('link')).toBeNull();
    },
  );
});
