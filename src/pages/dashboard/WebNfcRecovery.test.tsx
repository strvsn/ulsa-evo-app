import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NfcPanel } from '../../components/ble-settings/NfcPanel';
import { useBLE } from '../../hooks/useBLE';
import { CHARACTERISTIC_UUIDS, SERVICE_UUIDS, resetBLEAdapter } from '../../services/ble';
import { publishNfcRoutingIntent } from '../../services/nfc/intent';
import { useBleConnectionModal } from './useBleConnectionModal';
import { useDashboardNfc } from './useDashboardNfc';

function WebNfcSettings() {
  const ble = useBLE();
  const modal = useBleConnectionModal(ble);
  const nfc = useDashboardNfc(ble, modal.handleBLEModalDismiss);
  return <>
    <output data-testid="connection">{ble.connectionState}</output>
    <button onClick={() => void ble.disconnect()}>試験用の手動切断</button>
    <NfcPanel {...nfc.panelProps} onOpenBle={modal.handleOpenFromNfc} />
  </>;
}

afterEach(() => {
  resetBLEAdapter();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setupWeb(reader: boolean, sn?: string) {
  // Exercise the actual Web adapter and connection lifecycle. Only the browser APIs are simulated.
  const serial = vi.fn(async () => {
    if (!sn) throw new DOMException('Unavailable', 'SecurityError');
    return new DataView(new TextEncoder().encode(sn).buffer);
  });
  const startNotifications = vi.fn(async () => undefined);
  const gatt = {
    connect: async () => gatt,
    disconnect: vi.fn(),
    getPrimaryService: async (service: string) => ({
      getCharacteristic: async (uuid: string) => {
        if (service === SERVICE_UUIDS.DEVICE_INFORMATION && uuid === CHARACTERISTIC_UUIDS.SERIAL_NUMBER) {
          return { readValue: serial };
        }
        if (service === SERVICE_UUIDS.ENVIRONMENTAL_SENSING) {
          return Object.assign(new EventTarget(), {
            uuid, properties: { notify: true }, startNotifications, stopNotifications: vi.fn(),
          });
        }
        throw new DOMException('Not available on this unit', 'NotFoundError');
      },
    }),
  };
  const device = Object.assign(new EventTarget(), { id: 'opaque-id', name: 'ULSA EVO #7', gatt });
  const requestDevice = vi.fn(async () => device);
  vi.stubGlobal('navigator', { userAgent: 'Android Chrome/142', bluetooth: { requestDevice, getAvailability: async () => true } });
  if (reader) vi.stubGlobal('NDEFReader', class {
    onreading!: (event: unknown) => void;
    async scan() {
      const data = new DataView(new TextEncoder().encode('https://ulsa-evo.strvsn.net/app/open').buffer);
      this.onreading({ message: { records: [{ recordType: 'url', data }] } });
    }
  });

  render(<WebNfcSettings />);
  return { requestDevice, serial, gatt, startNotifications, device };
}

it.each([true, false])('requires a new manual selection after a blocked DIS serial (tag reader %s)', async reader => {
  const { requestDevice, serial, gatt, startNotifications } = setupWeb(reader);
  act(() => publishNfcRoutingIntent('1234567890ab'));
  const connect = screen.getByRole('button', { name: '指定された本体に接続する' });
  await waitFor(() => expect(connect).toBeEnabled());
  expect(requestDevice).not.toHaveBeenCalled();
  fireEvent.click(connect);
  expect(await screen.findByRole('alert')).toHaveTextContent('本体のSNを確認できないため、計測を開始していません');
  expect(serial).toHaveBeenCalledOnce();
  expect(gatt.disconnect).toHaveBeenCalledOnce();
  expect(startNotifications).not.toHaveBeenCalled();
  expect(screen.getByTestId('connection')).toHaveTextContent('disconnected');
  expect(screen.getByText(/「NFC指定を解除する」.*「本体にBLE接続する」/)).toBeVisible();
  const manual = () => screen.queryByRole('button', { name: '本体にBLE接続する' });
  if (reader) expect(manual()).toBeDisabled();
  else expect(manual()).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'NFC指定を解除する' }));
  expect(screen.queryByText('指定SN')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(requestDevice).toHaveBeenCalledOnce();
  expect(startNotifications).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '本体にBLE接続する' }));
  expect(requestDevice).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(screen.getByTestId('connection')).toHaveTextContent(/^connected$/));
  expect(startNotifications).toHaveBeenCalledTimes(3);
});

const a = '1234567890ab';
const b = '1234567890ac';
const success = 'このNFCタグの本体には接続済みです';
const request = async (id: string) => {
  await act(async () => publishNfcRoutingIntent(id));
  fireEvent.click(screen.getByRole('button', { name: '指定された本体に接続する' }));
};

it('withdraws a successful tag confirmation on disconnect and manual connection to another unit', async () => {
  const { serial } = setupWeb(false, a.toUpperCase());
  await request(a);
  expect(await screen.findByText(success)).toBeVisible();
  fireEvent.click(screen.getByText('試験用の手動切断'));
  await waitFor(() => expect(screen.getByTestId('connection')).toHaveTextContent(/^disconnected$/));
  expect(screen.queryByText(success)).toBeNull();
  serial.mockResolvedValue(new DataView(new TextEncoder().encode(b.toUpperCase()).buffer));
  fireEvent.click(screen.getByText('本体にBLE接続する'));
  await waitFor(() => expect(screen.getByTestId('connection')).toHaveTextContent(/^connected$/));
  expect(screen.queryByText(success)).toBeNull();
});

it('drops the previous target when an explicit read finds a launch-only tag', async () => {
  const { requestDevice } = setupWeb(true);
  await act(async () => publishNfcRoutingIntent(a));
  fireEvent.click(screen.getByText('登録済みのNFCタグを読み取る'));
  fireEvent.click(screen.getByText('NFCタグで接続'));
  expect(await screen.findByText(/個体指定の接続URLがありません/)).toBeVisible();
  expect(screen.queryByText('指定SN')).toBeNull();
  expect(screen.getByText('本体にBLE接続する')).toBeEnabled();
  expect(requestDevice).not.toHaveBeenCalled();
});

it('does not carry a mismatched serial warning onto the next tag or disable a fresh rejection', async () => {
  const { startNotifications } = setupWeb(false, b.toUpperCase());
  await request(a);
  expect(await screen.findByRole('alert')).toHaveTextContent('一致しません');
  await act(async () => publishNfcRoutingIntent(b));
  expect(screen.queryByRole('alert')).toBeNull();
  await request(a);
  expect(await screen.findByRole('alert')).toHaveTextContent('一致しません');
  expect(startNotifications).not.toHaveBeenCalled();
});

it('keeps the current link on cancel and asks for a fresh browser selection after confirmed disconnect', async () => {
  const { gatt, requestDevice, serial } = setupWeb(false, a.toUpperCase());
  await request(a);
  await screen.findByText(success);
  await act(async () => publishNfcRoutingIntent(b));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const switchButton = screen.getByText('接続先を切り替える');
  fireEvent.click(switchButton);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('切断'));
  expect(gatt.disconnect).not.toHaveBeenCalled();
  expect(screen.getByText(/切断.*指定された本体に接続する/)).toBeVisible();
  fireEvent.click(switchButton);
  await waitFor(() => expect(screen.getByTestId('connection')).toHaveTextContent(/^disconnected$/));
  expect(gatt.disconnect).toHaveBeenCalledOnce();
  expect(requestDevice).toHaveBeenCalledOnce();
  expect(screen.getByText('123456-7890AC')).toBeVisible();
  serial.mockResolvedValue(new DataView(new TextEncoder().encode(b.toUpperCase()).buffer));
  fireEvent.click(screen.getByText('指定された本体に接続する'));
  expect(await screen.findByText(success)).toBeVisible();
  expect(requestDevice).toHaveBeenCalledTimes(2);
});
