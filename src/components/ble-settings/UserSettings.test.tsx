import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceAlias } from './DeviceAlias';
import BLESettingsDrawer from '../BLESettingsDrawer';
import { drawerLayoutFixtureProps } from '../../../cypress/support/drawer-layout-fixture';
beforeEach(() => {
    vi.stubEnv('VITE_STM32_UPDATER_ENABLED', 'true');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});
async function openFirmwarePanelOffline(expectedCatalogs = 2) {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('catalog unavailable')));
    fireEvent.click(screen.getByRole('button', { name: /FW更新/ }));
    await waitFor(() => {
        const failures = screen.getAllByText(/配布情報の取得に失敗/);
        expect(failures).toHaveLength(expectedCatalogs);
        failures.forEach(message => expect(message).toHaveAttribute('role', 'alert'));
    });
}
describe('User settings without engineering controls', () => {
    it('uses the combined ESP32/STM32 refresh action and exposes busy/failure states', async () => {
        const refresh = vi.fn();
        const legacyStm32Refresh = vi.fn();
        const { rerender } = render(<BLESettingsDrawer {...drawerLayoutFixtureProps} onRefreshFirmwareVersions={refresh} onRefreshStm32FirmwareVersion={legacyStm32Refresh}/>);
        await openFirmwarePanelOffline();
        fireEvent.click(screen.getByRole('button', { name: 'バージョンを再確認' }));
        expect(refresh).toHaveBeenCalledOnce();
        expect(legacyStm32Refresh).not.toHaveBeenCalled();
        rerender(<BLESettingsDrawer {...drawerLayoutFixtureProps} firmwareInfoBusy onRefreshFirmwareVersions={refresh}/>);
        expect(screen.getByRole('button', { name: 'バージョンを取得中…' })).toBeDisabled();
        rerender(<BLESettingsDrawer {...drawerLayoutFixtureProps} firmwareInfoError="ESP32のバージョンを取得できませんでした。" onRefreshFirmwareVersions={refresh}/>);
        expect(screen.getByText('ESP32のバージョンを取得できませんでした。')).toHaveAttribute('role', 'alert');
        expect(screen.getByRole('button', { name: 'バージョンを再確認' })).toBeEnabled();
    });
    it.each([true, false])('requires BLE to read versions with STM32 updates enabled=%s', async (enabled) => {
        vi.stubEnv('VITE_STM32_UPDATER_ENABLED', String(enabled));
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} connectionState="disconnected"/>);
        await openFirmwarePanelOffline(enabled ? 2 : 1);
        expect(screen.getByText('本体にBLE接続すると、バージョンを取得できます。')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'バージョンを再確認' })).toBeDisabled();
    });
    it('orders the user settings categories by the requested workflow', () => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps}/>);
        const navigation = screen.getByRole('navigation', { name: '設定カテゴリ' });
        expect(Array.from(navigation.querySelectorAll('button > span'), (element) => element.textContent))
            .toEqual(['概要', 'NFC', 'FW更新', '出荷成績書', 'カード/ログ', '時刻', '計測設定', '表示', '情報']);
    });
    it('moves device information and LED brightness to their task categories', async () => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps}/>);
        expect(screen.queryByRole('button', { name: /サンプル/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^デバイス/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /計測設定/ })).toBeInTheDocument();
        expect(screen.queryByText(/Device ID:/)).not.toBeInTheDocument();
        expect(screen.queryByText('Secure')).not.toBeInTheDocument();
        await openFirmwarePanelOffline();
        expect(screen.getByText('本体情報')).toBeInTheDocument();
        expect(screen.getByText('ESP32ファームウェア')).toBeInTheDocument();
        expect(screen.getByText('STM32ファームウェア')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        expect(screen.getByText('LEDの明るさ')).toBeInTheDocument();
        expect(screen.getByText('接続や計測がうまくいかないとき')).toBeInTheDocument();
        expect(screen.queryByText('風速LED連動')).not.toBeInTheDocument();
        expect(screen.queryByText('通信ファームウェア')).not.toBeInTheDocument();
        expect(screen.queryByText('計測ファームウェア')).not.toBeInTheDocument();
        for (const label of ['ESP32 Build', 'STM32 Raw', 'ESP32モード', 'デバイスヘルス', 'BLE機能', 'リセット操作', 'Notify']) {
            expect(screen.queryByText(label)).not.toBeInTheDocument();
        }
    });
    it('keeps the wind-reactive feature hidden without invoking its setter', () => {
        const onSetLedWindReactive = vi.fn();
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} onSetLedWindReactive={onSetLedWindReactive}/>);
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        expect(screen.queryByLabelText('風速LED連動')).not.toBeInTheDocument();
        expect(screen.queryByText(/風の強さを色で知らせる/)).not.toBeInTheDocument();
        expect(onSetLedWindReactive).not.toHaveBeenCalled();
    });
    it('keeps Node ID and measurement settings without raw protocol diagnostics', () => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} i2cConfigStatus={{ ...drawerLayoutFixtureProps.i2cConfigStatus!, configFlags: 0 }}/>);
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        expect(screen.getByTestId('i2c-node-id-input')).toBeInTheDocument();
        expect(screen.getByText('0〜255の番号で本体を区別します。保存するとすぐ反映されます。')).toBeInTheDocument();
        expect(screen.queryByTestId('i2c-address-input')).not.toBeInTheDocument();
        expect(screen.queryByText('I2C Address')).not.toBeInTheDocument();
        expect(screen.queryByText('REG_VERSION / Target')).not.toBeInTheDocument();
        expect(screen.queryByText('I2C詳細')).not.toBeInTheDocument();
        expect(screen.getAllByText('保存')).toHaveLength(3);
        expect(screen.getByTestId('i2c-node-id-set')).toHaveClass('device-setting-save');
        expect(screen.getByTestId('i2c-node-id-set').querySelector('ion-icon')).not.toBeNull();
        expect(screen.getByText('デフォルトに復元')).toBeInTheDocument();
        expect(screen.getByText(/回数を増やすと風速の表示は安定/)).toBeInTheDocument();
        expect(screen.getByText(/上下反転.*再起動後に反映/)).toBeInTheDocument();
        expect(screen.queryByText('設定を保存')).not.toBeInTheDocument();
        expect(screen.queryByText('更新')).not.toBeInTheDocument();
        expect(screen.queryByText('破棄')).not.toBeInTheDocument();
        expect(screen.queryByText('変更を取り消す')).not.toBeInTheDocument();
    });
    it.each(['12.9', '1e2', '12a', '', '-1', '256', '0', '255'])('validates the entire Node ID before saving %s', async (value) => {
        const write = vi.fn().mockResolvedValue(true);
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} onWriteI2cConfig={write}/>);
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        fireEvent(screen.getByTestId('i2c-node-id-input'), new CustomEvent('ionInput', { detail: { value }, bubbles: true }));
        fireEvent.click(screen.getByTestId('i2c-node-id-set'));
        if (value === '0' || value === '255') {
            await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
            expect(write.mock.calls).toEqual([[{ op: 'setNodeId', value: Number(value) }], [{ op: 'save' }]]);
        }
        else {
            expect(screen.getByText('0〜255の整数を入力してください。')).toBeInTheDocument();
            expect(write).not.toHaveBeenCalled();
        }
    });
    it.each([
        { configFlags: 0x00, rebootRequired: false, unsaved: false },
        { configFlags: 0x01, rebootRequired: false, unsaved: true },
        { configFlags: 0x02, rebootRequired: true, unsaved: false },
        { configFlags: 0x03, rebootRequired: true, unsaved: true },
        { configFlags: 0x04, rebootRequired: false, unsaved: false }
    ])('distinguishes unsaved changes from restart and write status (flags $configFlags)', ({ configFlags, rebootRequired, unsaved }) => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} i2cConfigStatus={{ ...drawerLayoutFixtureProps.i2cConfigStatus!, configFlags, rebootRequired }}/>);
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        expect(screen.queryByText('未保存') !== null).toBe(unsaved);
        expect(screen.queryByText('再起動待ち') !== null).toBe(rebootRequired);
    });
    it('sets and persists a measurement setting in one user action', async () => {
        const onWriteI2cConfig = vi.fn().mockResolvedValue(true);
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} i2cConfigStatus={{ ...drawerLayoutFixtureProps.i2cConfigStatus!, configFlags: 0 }} onWriteI2cConfig={onWriteI2cConfig}/>);
        fireEvent.click(screen.getByRole('button', { name: /計測設定/ }));
        fireEvent.click(screen.getByTestId('i2c-node-id-set'));
        await waitFor(() => expect(onWriteI2cConfig).toHaveBeenCalledTimes(2));
        expect(onWriteI2cConfig).toHaveBeenNthCalledWith(1, { op: 'setNodeId', value: 101 });
        expect(onWriteI2cConfig).toHaveBeenNthCalledWith(2, { op: 'save' });
    });
    it.each([
        [{}, '処理中'],
        [{ fileOpen: true, bufferedBytes: 128 }, '処理中'],
        [{ recordingRequested: true }, '処理中'],
        [{ recordingRequested: true, inputPaused: true }, '計測モードへの復帰待ち'],
        [{ recordingRequested: true, recovering: true, errorStop: true }, 'カード復旧中']
    ] as const)('shows the card worker state without claiming a stop (%o)', (state, label) => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps} cardLogDetailStatus={{
                ...drawerLayoutFixtureProps.cardLogDetailStatus!, protocolVersion: 2, loggingEnabled: false,
                fileOpen: false, bufferedBytes: 0, slowWrite: false, errorStop: false, stopReasonCode: 0,
                recordingRequested: false, quiescent: false, ...state,
            }}/>);
        fireEvent.click(screen.getByRole('button', { name: /カード\/ログ/ }));
        const card = screen.getByRole('heading', { name: 'カードの記録' }).closest('section')!;
        expect(card).toHaveTextContent(label);
        expect(card).not.toHaveTextContent(/停止処理中|停止中|エラーで停止/);
    });
    it('shows card used and free capacity with the shared visual meter', () => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps}/>);
        fireEvent.click(screen.getByRole('button', { name: /カード\/ログ/ }));
        expect(screen.getByRole('progressbar', { name: 'カード容量使用率' }))
            .toHaveAttribute('aria-valuenow', '68.4');
        expect(screen.getByLabelText('カード保存容量')).toHaveTextContent(/使用済み\s*5472 MB/);
        expect(screen.getByLabelText('カード保存容量')).toHaveTextContent(/空き\s*2528 MB/);
        expect(screen.queryByText('使用容量')).not.toBeInTheDocument();
        expect(screen.queryByText('空き容量')).not.toBeInTheDocument();
        expect(screen.queryByText('総容量')).not.toBeInTheDocument();
    });
    it('orders card features before app logs and uses the simplified auto-start row', () => {
        render(<BLESettingsDrawer {...drawerLayoutFixtureProps}/>);
        fireEvent.click(screen.getByRole('button', { name: /カード\/ログ/ }));
        expect(screen.queryByText('記録間隔へ')).toBeNull();
        expect(screen.getByText('カード形式')).not.toBeVisible();
        expect(screen.getByText('エラーで停止')).toBeVisible();
        fireEvent.click(screen.getByText('カードの詳細'));
        expect(screen.getByText('カード形式')).toBeVisible();
        const cardSection = screen.getByRole('heading', { name: 'カードの記録' }).closest('section')!;
        const appLogSection = screen.getByRole('heading', { name: 'アプリ内ログ' }).closest('section')!;
        expect(cardSection.compareDocumentPosition(appLogSection) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
        expect(screen.getByText('電源オンでログ自動開始')).toBeInTheDocument();
        expect(screen.getByLabelText('電源オンでログ自動開始')).toBeInTheDocument();
        expect(screen.queryByText('有効')).not.toBeInTheDocument();
        expect(screen.queryByText('無効')).not.toBeInTheDocument();
    });
});
it('only offers deletion after a saved device alias is cleared', () => {
    const serial = '1234567890AB';
    const key = 'ulsa-evo.alias.v1.' + serial;
    localStorage.removeItem(key);
    render(<DeviceAlias serial={serial}/>);
    fireEvent.click(screen.getByText('この端末での呼び名'));
    const input = screen.getByLabelText('本体の別名');
    const save = screen.getByRole('button', { name: '別名を保存' });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: ' 屋上 ' } });
    fireEvent.click(save);
    expect(localStorage.getItem(key)).toBe('屋上');
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '別名を削除' }));
    expect(localStorage.getItem(key)).toBeNull();
    expect(save).toBeDisabled();
});
