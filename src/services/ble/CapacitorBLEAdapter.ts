import { Capacitor } from '@capacitor/core';
import { BleClient } from '@capacitor-community/bluetooth-le';
import type { SensorData, DeviceInfo, CardStatus, CardLogControlStatus, CardLogDetailStatus, CardLogSettingsStatus, CardLogSettingsWriteRequest, DeviceModeStatus, DeviceResetStatus, DeviceResetTarget, I2cConfigStatus, I2cConfigWriteRequest, Stm32FirmwareVersionStatus, SampleMetadataStatus, DeviceHealthStatus, BLECapabilitiesStatus, LEDBrightnessStatus, LEDWindReactiveConfig, LEDWindReactiveStatus, OtaControlOp, OtaControlStatus, Stm32UpdateControlOp, Stm32UpdateControlSessionBinding, Stm32UpdateControlStatus, RtcTimezoneStatus, RtcTimezoneWriteRequest } from '../../types/ble';
import type { IBLEAdapter, BLEConnectionState, BLEDevice as AppBLEDevice, BLEParseErrorStats, NotificationStartResult, SensorFieldName, SensorNotificationEvent, SensorStatusCallback, } from './IBLEAdapter';
import { SERVICE_UUIDS, CHARACTERISTIC_UUIDS } from './bleConstants';
import { createEmptySensorData } from './sensorDataDefaults';
import { parseDeviceModeStatus } from './deviceModeStatus';
import { parseCardLogDetailStatus } from './bleDataParser';
import { logBLEDebug } from './bleLogger';
import { readCapacitorBleCapabilitiesStatus, readCapacitorBleDeviceHealthStatus, readCapacitorBleDeviceInfo, readCapacitorBleProductSerial, readCapacitorBleDeviceModeStatus, readCapacitorBleDeviceResetStatus, readCapacitorBleI2cConfigStatus, readCapacitorBleLedBrightness, readCapacitorBleLedWindReactive, readCapacitorBleOtaControlStatus, readCapacitorBleSampleMetadataStatus, readCapacitorBleCardLogControlStatus, readCapacitorBleCardLogDetailStatus, readCapacitorBleCardLogSettingsStatus, readCapacitorBleCardStatus, readCapacitorBleStm32FirmwareVersion, readCapacitorBleStm32UpdateControlStatus, writeCapacitorBleI2cConfig, writeCapacitorBleLedBrightness, writeCapacitorBleLedWindReactive, writeCapacitorBleOtaControl, writeCapacitorBleStm32UpdateControl, writeCapacitorBleDeviceReset, writeCapacitorBleCardLogging, writeCapacitorBleCardLogSettings, } from './capacitorBleFeatureAccessors';
import { startCapacitorBleSensorNotifications, stopCapacitorBleSensorNotifications, } from './capacitorBleSensorNotifications';
import { recordPerfEvent } from '../../utils/renderPerfDiagnostics';
import { CAPACITOR_NFC_DUPLICATE_CHECK_MS, CapacitorBleScanner } from './capacitorBleScanner';
import { readCapacitorShippingReport } from './shippingReportAccessors';
import { normalizeCapacitorBleScanResult } from './capacitorBleScanResults';
import { CapacitorBleDeviceIdentify } from './capacitorBleDeviceIdentify';
import { readCapacitorBleRtcTimezoneStatus, writeCapacitorBleRtcTimezone, } from './capacitorBleRtcTimezoneAccessors';
export { CAPACITOR_BLE_SCAN_DURATION_MS, CAPACITOR_BLE_SCAN_START_TIMEOUT_MS, } from './capacitorBleScanner';
export class CapacitorBLEAdapter implements IBLEAdapter {
    readonly optionalReadScheduling = 'serial' as const;
    private connectionState: BLEConnectionState = 'disconnected';
    private connectedDeviceId: string | null = null;
    private sensorData: SensorData = createEmptySensorData();
    private notificationCallback: ((event: SensorNotificationEvent) => void) | null = null;
    private sensorStatusCallback: SensorStatusCallback | null = null;
    private connectionGeneration = 0;
    private pendingConnect: Promise<void> | null = null;
    private pendingDisconnect: Promise<void> | null = null;
    private sensorStatusPollInterval: ReturnType<typeof setInterval> | null = null;
    private sensorNotificationSession = 0;
    private readonly optionalSubscriptions = new Map<string, {
        started: boolean;
    }>();
    private parseErrorCount = 0;
    private lastParseError: string | null = null;
    private scanner = new CapacitorBleScanner();
    private deviceIdentify = new CapacitorBleDeviceIdentify(() => this.connectedDeviceId, () => this.scanner.stop());
    async initialize(): Promise<void> {
        await BleClient.initialize();
    }
    async stopScan(): Promise<void> {
        await this.scanner.stop();
    }
    async scanDevices(onDeviceFound?: (device: AppBLEDevice) => void, stopAfterRoutingId?: string): Promise<AppBLEDevice[]> {
        const devices: AppBLEDevice[] = [];
        const upsertDevice = (device: AppBLEDevice) => {
            const index = devices.findIndex((d) => d.deviceId === device.deviceId);
            if (index >= 0) {
                devices[index] = { ...devices[index], ...device };
                onDeviceFound?.(devices[index]);
                return;
            }
            devices.push(device);
            onDeviceFound?.(device);
        };
        await this.scanner.scan([SERVICE_UUIDS.ENVIRONMENTAL_SENSING], (result) => {
            const device = normalizeCapacitorBleScanResult(result);
            if (device)
                upsertDevice(device);
            return stopAfterRoutingId !== undefined && device?.routingId === stopAfterRoutingId;
        }, stopAfterRoutingId === undefined ? undefined : CAPACITOR_NFC_DUPLICATE_CHECK_MS);
        return devices.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
    }
    async scanAndSelect(): Promise<AppBLEDevice | null> {
        const devices = await this.scanDevices();
        if (devices.length === 1) {
            return devices[0];
        }
        if (devices.length > 1) {
            logBLEDebug('[BLE] 複数デバイス検出: scanAndSelectでは自動選択しません', devices);
        }
        return null;
    }
    repairField?: IBLEAdapter['repairField'];
    async readLinkHistory() {
        if (!this.connectedDeviceId)
            return null;
        return BleClient.read(this.connectedDeviceId, SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.LINK_HISTORY);
    }
    async connect(deviceId: string, onDisconnect?: (nativeCode?: string) => void): Promise<void> {
        if (this.connectionState !== 'disconnected') {
            throw new Error('現在の接続処理が終わってから、もう一度お試しください。');
        }
        const operation = this.connectNative(deviceId, onDisconnect);
        this.pendingConnect = operation;
        try {
            await operation;
        }
        finally {
            if (this.pendingConnect === operation)
                this.pendingConnect = null;
        }
    }
    private async connectNative(deviceId: string, onDisconnect?: (nativeCode?: string) => void): Promise<void> {
        this.pendingDisconnect = null;
        this.connectionState = 'connecting';
        const generation = ++this.connectionGeneration;
        try {
            await this.deviceIdentify.waitForIdle();
            const onNativeDisconnect = (disconnectedId: string, code?: string) => {
                if (generation === this.connectionGeneration && disconnectedId === deviceId) {
                    this.connectionGeneration++;
                    this.connectionState = 'disconnected';
                    this.connectedDeviceId = null;
                    this.pendingDisconnect = null;
                    this.clearLocalNotificationState();
                    onDisconnect?.(code);
                }
            };
            if (Capacitor.getPlatform() === 'ios') {
                await BleClient.connect(deviceId, onNativeDisconnect, { skipDescriptorDiscovery: true });
            }
            else {
                await BleClient.connect(deviceId, onNativeDisconnect);
            }
            if (generation !== this.connectionGeneration)
                return;
            this.connectionState = 'connected';
            this.connectedDeviceId = deviceId;
        }
        catch (error) {
            if (generation !== this.connectionGeneration)
                throw error;
            this.connectionGeneration++;
            this.connectionState = 'disconnected';
            this.connectedDeviceId = null;
            throw error;
        }
    }
    async identifyDevice(deviceId: string): Promise<void> {
        return this.deviceIdentify.identify(deviceId);
    }
    disconnect(): Promise<void> {
        if (this.pendingDisconnect)
            return this.pendingDisconnect;
        const operation = this.disconnectNative(this.connectionGeneration).finally(() => {
            if (this.pendingDisconnect === operation)
                this.pendingDisconnect = null;
        });
        this.pendingDisconnect = operation;
        return operation;
    }
    private async disconnectNative(generation: number): Promise<void> {
        if (this.pendingConnect)
            await this.pendingConnect.catch(() => undefined);
        if (generation !== this.connectionGeneration || !this.connectedDeviceId)
            return;
        const deviceId = this.connectedDeviceId;
        this.connectionState = 'disconnecting';
        await this.stopCardLogDetailNotifications();
        if (generation !== this.connectionGeneration)
            return;
        await this.stopDeviceModeNotifications();
        if (generation !== this.connectionGeneration)
            return;
        await this.stopSensorNotifications();
        if (generation !== this.connectionGeneration)
            return;
        await BleClient.disconnect(deviceId);
        if (generation !== this.connectionGeneration)
            return;
        this.connectionGeneration++;
        this.connectionState = 'disconnected';
        this.connectedDeviceId = null;
        this.optionalSubscriptions.clear();
    }
    captureConnection(deviceId: string): () => boolean {
        const generation = this.connectionGeneration;
        return () => this.connectionGeneration === generation && this.connectedDeviceId === deviceId &&
            this.connectionState === 'connected';
    }
    getConnectionState(): BLEConnectionState {
        return this.connectionState;
    }
    async readConnectedRssi(): Promise<number | null> {
        if (this.connectionState !== 'connected' || !this.connectedDeviceId) {
            return null;
        }
        const rssi = await BleClient.readRssi(this.connectedDeviceId);
        return Number.isFinite(rssi) ? rssi : null;
    }
    getParseErrorStats(): BLEParseErrorStats {
        return {
            count: this.parseErrorCount,
            lastError: this.lastParseError,
        };
    }
    private resetParseErrorStats(): void {
        this.parseErrorCount = 0;
        this.lastParseError = null;
    }
    private resetSensorDataState(): void {
        this.sensorData = createEmptySensorData();
    }
    private clearSensorStatusPolling(): void {
        if (this.sensorStatusPollInterval !== null) {
            clearInterval(this.sensorStatusPollInterval);
            this.sensorStatusPollInterval = null;
        }
    }
    private invalidateSensorNotificationSession(): void {
        this.repairField = undefined;
        this.sensorNotificationSession++;
    }
    private clearLocalNotificationState(): void {
        this.invalidateSensorNotificationSession();
        this.notificationCallback = null;
        this.sensorStatusCallback = null;
        this.clearSensorStatusPolling();
        this.resetSensorDataState();
        this.optionalSubscriptions.clear();
    }
    private emitParsedSensorData(update: () => void, changedField: SensorFieldName): void {
        try {
            recordPerfEvent('CapacitorBLEAdapter.sensorFieldUpdate');
            update();
            const receivedAt = Date.now();
            this.sensorData.timestamp = receivedAt;
            recordPerfEvent('CapacitorBLEAdapter.emitSensorField');
            this.notificationCallback?.({
                changedField,
                latestSnapshot: { ...this.sensorData },
                receivedAt,
            });
        }
        catch (error) {
            this.parseErrorCount++;
            this.lastParseError = error instanceof Error ? error.message : String(error);
            console.warn('[BLE] センサーデータ解析エラー。sampleを破棄します:', error);
        }
    }
    async startSensorNotifications(callback: (event: SensorNotificationEvent) => void, onSensorStatus?: SensorStatusCallback): Promise<NotificationStartResult> {
        if (!this.connectedDeviceId) {
            throw new Error('デバイスが接続されていません');
        }
        const deviceId = this.connectedDeviceId;
        const sensorNotificationSession = ++this.sensorNotificationSession;
        this.notificationCallback = callback;
        this.sensorStatusCallback = onSensorStatus ?? null;
        this.resetParseErrorStats();
        this.resetSensorDataState();
        return startCapacitorBleSensorNotifications({
            installRepair: repair => { this.repairField = repair; },
            deviceId,
            emitParsedSensorData: (update, requiredField) => this.emitParsedSensorData(update, requiredField),
            updateSensorData: (patch) => {
                this.sensorData = { ...this.sensorData, ...patch };
            },
            onSensorStatus: (status) => this.sensorStatusCallback?.(status),
            setSensorStatusPollInterval: (interval) => {
                if (this.sensorNotificationSession !== sensorNotificationSession
                    || this.connectedDeviceId !== deviceId
                    || this.notificationCallback === null) {
                    clearInterval(interval);
                    return;
                }
                this.clearSensorStatusPolling();
                this.sensorStatusPollInterval = interval;
            },
            isSessionActive: () => (this.sensorNotificationSession === sensorNotificationSession
                && this.connectedDeviceId === deviceId
                && this.notificationCallback !== null),
            stopSensorNotifications: () => this.stopSensorNotifications(),
        });
    }
    async stopSensorNotifications(): Promise<void> {
        this.invalidateSensorNotificationSession();
        this.notificationCallback = null;
        this.sensorStatusCallback = null;
        this.clearSensorStatusPolling();
        if (!this.connectedDeviceId)
            return;
        const deviceId = this.connectedDeviceId;
        const session = this.sensorNotificationSession;
        await stopCapacitorBleSensorNotifications(deviceId, () => session === this.sensorNotificationSession);
    }
    async getDeviceInfo(): Promise<DeviceInfo> {
        if (!this.connectedDeviceId) {
            throw new Error('デバイスが接続されていません');
        }
        return readCapacitorBleDeviceInfo(this.connectedDeviceId);
    }
    async getProductSerialNumber(): Promise<string | null> {
        return this.connectedDeviceId ? readCapacitorBleProductSerial(this.connectedDeviceId) : null;
    }
    async getStm32FirmwareVersion(): Promise<Stm32FirmwareVersionStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleStm32FirmwareVersion(this.connectedDeviceId);
    }
    async getSampleMetadataStatus(): Promise<SampleMetadataStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleSampleMetadataStatus(this.connectedDeviceId);
    }
    async getDeviceHealthStatus(): Promise<DeviceHealthStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleDeviceHealthStatus(this.connectedDeviceId);
    }
    async getCapabilitiesStatus(): Promise<BLECapabilitiesStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleCapabilitiesStatus(this.connectedDeviceId);
    }
    async getShippingReport(isCurrent = () => this.connectionState === 'connected') {
        const deviceId = this.connectedDeviceId;
        if (!deviceId)
            return null;
        return readCapacitorShippingReport(deviceId, () => this.connectedDeviceId === deviceId && isCurrent());
    }
    async getLedBrightness(): Promise<LEDBrightnessStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleLedBrightness(this.connectedDeviceId);
    }
    async setLedBrightness(brightness: number): Promise<LEDBrightnessStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleLedBrightness(this.connectedDeviceId, brightness);
    }
    async getLedWindReactive(): Promise<LEDWindReactiveStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleLedWindReactive(this.connectedDeviceId);
    }
    async setLedWindReactive(config: LEDWindReactiveConfig): Promise<LEDWindReactiveStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleLedWindReactive(this.connectedDeviceId, config);
    }
    async getOtaControlStatus(): Promise<OtaControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleOtaControlStatus(this.connectedDeviceId);
    }
    async writeOtaControl(op: OtaControlOp): Promise<OtaControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleOtaControl(this.connectedDeviceId, op);
    }
    async getStm32UpdateControlStatus(): Promise<Stm32UpdateControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleStm32UpdateControlStatus(this.connectedDeviceId);
    }
    async writeStm32UpdateControl(op: Stm32UpdateControlOp, binding?: Stm32UpdateControlSessionBinding): Promise<Stm32UpdateControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleStm32UpdateControl(this.connectedDeviceId, op, binding);
    }
    async getDeviceResetStatus(): Promise<DeviceResetStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleDeviceResetStatus(this.connectedDeviceId);
    }
    async resetDevice(target: DeviceResetTarget): Promise<DeviceResetStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleDeviceReset(this.connectedDeviceId, target);
    }
    async getCardStatus(): Promise<CardStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleCardStatus(this.connectedDeviceId);
    }
    async getCardLogControlStatus(): Promise<CardLogControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleCardLogControlStatus(this.connectedDeviceId);
    }
    async getCardLogDetailStatus(): Promise<CardLogDetailStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleCardLogDetailStatus(this.connectedDeviceId);
    }
    private async startOptionalNotification<T>(characteristic: string, parse: (value: DataView) => T, callback: (status: T) => void): Promise<boolean> {
        const deviceId = this.connectedDeviceId;
        if (!deviceId || this.connectionState !== 'connected')
            return false;
        const previousStop = this.stopOptionalNotification(characteristic);
        const owner = { started: false };
        this.optionalSubscriptions.set(characteristic, owner);
        const current = () => this.optionalSubscriptions.get(characteristic) === owner
            && this.connectionState === 'connected' && this.connectedDeviceId === deviceId;
        await previousStop;
        if (!current())
            return false;
        owner.started = true;
        try {
            await BleClient.startNotifications(deviceId, SERVICE_UUIDS.ULSA_WIND, characteristic, value => {
                if (!current())
                    return;
                try {
                    callback(parse(value));
                }
                catch (error) {
                    console.warn('[BLE] 状態通知の解析失敗:', characteristic, error);
                }
            });
            return current();
        }
        catch (error) {
            if (current()) {
                await this.stopOptionalNotification(characteristic);
                console.warn('[BLE] 状態通知の開始失敗:', characteristic, error);
            }
            return false;
        }
    }
    private async stopOptionalNotification(characteristic: string): Promise<void> {
        const owner = this.optionalSubscriptions.get(characteristic);
        this.optionalSubscriptions.delete(characteristic);
        if (!this.connectedDeviceId || !owner?.started)
            return;
        try {
            await BleClient.stopNotifications(this.connectedDeviceId, SERVICE_UUIDS.ULSA_WIND, characteristic);
        }
        catch { /* Optional cleanup may already have completed. */ }
    }
    startCardLogDetailNotifications(callback: (status: CardLogDetailStatus) => void): Promise<boolean> {
        return this.startOptionalNotification(CHARACTERISTIC_UUIDS.CARD_LOG_DETAIL, parseCardLogDetailStatus, callback);
    }
    stopCardLogDetailNotifications(): Promise<void> {
        return this.stopOptionalNotification(CHARACTERISTIC_UUIDS.CARD_LOG_DETAIL);
    }
    async getCardLogSettingsStatus(): Promise<CardLogSettingsStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleCardLogSettingsStatus(this.connectedDeviceId);
    }
    async setCardLogging(enabled: boolean): Promise<CardLogControlStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleCardLogging(this.connectedDeviceId, enabled);
    }
    async writeCardLogSettings(request: CardLogSettingsWriteRequest): Promise<CardLogSettingsStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleCardLogSettings(this.connectedDeviceId, request);
    }
    async getDeviceModeStatus(): Promise<DeviceModeStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleDeviceModeStatus(this.connectedDeviceId);
    }
    startDeviceModeNotifications(callback: (status: DeviceModeStatus) => void): Promise<boolean> {
        return this.startOptionalNotification(CHARACTERISTIC_UUIDS.DEVICE_MODE, parseDeviceModeStatus, callback);
    }
    stopDeviceModeNotifications(): Promise<void> {
        return this.stopOptionalNotification(CHARACTERISTIC_UUIDS.DEVICE_MODE);
    }
    async getI2cConfigStatus(): Promise<I2cConfigStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return readCapacitorBleI2cConfigStatus(this.connectedDeviceId);
    }
    async writeI2cConfig(request: I2cConfigWriteRequest): Promise<I2cConfigStatus | null> {
        if (!this.connectedDeviceId) {
            return null;
        }
        return writeCapacitorBleI2cConfig(this.connectedDeviceId, request);
    }
    async getRtcTimezoneStatus(): Promise<RtcTimezoneStatus | null> {
        if (!this.connectedDeviceId)
            return null;
        return readCapacitorBleRtcTimezoneStatus(this.connectedDeviceId);
    }
    async writeRtcTimezone(request: RtcTimezoneWriteRequest): Promise<RtcTimezoneStatus | null> {
        if (!this.connectedDeviceId)
            return null;
        return writeCapacitorBleRtcTimezone(this.connectedDeviceId, request);
    }
    isSupported(): boolean {
        return true;
    }
    async isEnabled(): Promise<boolean> {
        try {
            return await BleClient.isEnabled();
        }
        catch {
            return false;
        }
    }
}
