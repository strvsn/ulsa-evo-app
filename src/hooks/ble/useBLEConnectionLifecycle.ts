import { useManualDisconnect } from './useManualDisconnect';
import { LinkHealth } from './linkHealth';
import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { createEmptyDeviceInfo } from '../../services/ble/sensorDataDefaults';
import { logBLEDebug } from '../../services/ble/bleLogger';
import type { IBLEAdapter, BLEPlatformInfo, BLEParseErrorStats, SensorNotificationEvent, } from '../../services/ble';
import type { BLECapabilitiesStatus, DeviceHealthStatus, DeviceInfo, DeviceModeStatus, I2cConfigStatus, LEDBrightnessStatus, RtcTimeStatus, SampleMetadataStatus, CardLogControlStatus, CardLogDetailStatus, CardLogSettingsStatus, CardStatus, SensorData, Stm32FirmwareVersionStatus, } from '../../types/ble';
import { recordPerfEvent } from '../../utils/renderPerfDiagnostics';
import { normalizeBleUserMessage } from '../../utils/normalizeBleUserMessage';
import { EMPTY_PARSE_ERROR_STATS, EMPTY_RTC_TIME_STATUS, } from './constants';
import { validateNotificationStartResult } from './deviceList';
import { areDeviceModeStatusesEqual } from './statusEquality';
import { synchronizeConnectedNodeId } from './connectedNodeIdentity';
import { useConnectedSensorMonitors } from './useConnectedSensorMonitors';
import { startOptionalConnectionInitialization, withOptionalConnectionTimeout, OPTIONAL_CONNECTION_TASK_TIMEOUT_MS } from './optionalConnectionInitialization';
import { useBLEDeviceDiscovery } from './useBLEDeviceDiscovery';
import { useSensorUiFrameCommit } from './useSensorUiFrameCommit';
import { useSensorNotificationPauseController } from './useSensorNotificationPauseController';
import { readCardLogControlSafely } from './readCardLogControlSafely';
import type { BLEConnectionState, BLEDataState, BLEDeviceInfo, SensorDisplayUpdate, SensorFieldReceivedAt } from './types';
import { readRouteIdentity } from './readRouteIdentity';
import { useBLENfcRouting } from './useBLENfcRouting';
import { useBLERecovery } from './useBLERecovery';
import { useRtcTimezoneRead } from './useRtcTimezoneRead';
type StateSetter<T> = Dispatch<SetStateAction<T>>;
interface UseBLEConnectionLifecycleOptions {
    recoveryBlocked: boolean;
    adapterRef: MutableRefObject<IBLEAdapter | null>;
    connectionState: BLEConnectionState;
    platformInfo: BLEPlatformInfo | null;
    backgroundSensorDisplayActiveRef: MutableRefObject<boolean>;
    lastSensorDataAtRef: MutableRefObject<number | null>;
    rtcRefreshInFlightRef: MutableRefObject<boolean>;
    setConnectionState: StateSetter<BLEConnectionState>;
    setConnectedDevice: StateSetter<BLEDeviceInfo | null>;
    setAvailableDevices: StateSetter<BLEDeviceInfo[]>;
    setIdentifyingDeviceId: StateSetter<string | null>;
    setSensorData: StateSetter<SensorData | null>;
    setSensorFieldReceivedAt: StateSetter<SensorFieldReceivedAt>;
    setDataState: StateSetter<BLEDataState>;
    setLastSensorDataAt: StateSetter<number | null>;
    setDeviceInfo: StateSetter<DeviceInfo | null>;
    setStm32FirmwareVersion: StateSetter<Stm32FirmwareVersionStatus | null>;
    setStm32FirmwareVersionLastReadAt: StateSetter<number | null>;
    setSampleMetadataStatus: StateSetter<SampleMetadataStatus | null>;
    setSampleMetadataLastReadAt: StateSetter<number | null>;
    setDeviceHealthStatus: StateSetter<DeviceHealthStatus | null>;
    setDeviceHealthLastReadAt: StateSetter<number | null>;
    setCapabilitiesStatus: StateSetter<BLECapabilitiesStatus | null>;
    setCapabilitiesLastReadAt: StateSetter<number | null>;
    setLedBrightnessStatus: StateSetter<LEDBrightnessStatus | null>;
    setLedBrightnessSupported: StateSetter<boolean | null>;
    setLedBrightnessBusy: StateSetter<boolean>;
    setCardStatus: StateSetter<CardStatus | null>;
    setCardStatusLastReadAt: StateSetter<number | null>;
    setCardLogControlStatus: StateSetter<CardLogControlStatus | null>;
    setCardLogControlSupported: StateSetter<boolean | null>;
    setCardLogControlBusy: StateSetter<boolean>;
    setCardLogDetailStatus: StateSetter<CardLogDetailStatus | null>;
    setCardLogDetailLastReadAt: StateSetter<number | null>;
    setCardLogSettingsStatus: StateSetter<CardLogSettingsStatus | null>;
    setCardLogSettingsLastReadAt: StateSetter<number | null>;
    setCardLogSettingsBusy: StateSetter<boolean>;
    setRtcTimeStatus: StateSetter<RtcTimeStatus>;
    setDeviceModeStatus: StateSetter<DeviceModeStatus | null>;
    setDeviceModeLastReadAt: StateSetter<number | null>;
    setDeviceModeNotifyActive: StateSetter<boolean>;
    setDeviceModeSupported: StateSetter<boolean | null>;
    setI2cConfigStatus: StateSetter<I2cConfigStatus | null>;
    setI2cConfigSupported: StateSetter<boolean | null>;
    setI2cConfigBusy: StateSetter<boolean>;
    setParseErrorStats: StateSetter<BLEParseErrorStats>;
    setError: StateSetter<string | null>;
    publishTimelineSample: (sample: SensorData, deviceId: string) => void;
    publishDisplaySample: (update: SensorDisplayUpdate) => void;
    clearDisplaySample: () => void;
    updateCardStatus: (status: CardStatus | null) => void;
    updateCardLogControlStatus: (status: CardLogControlStatus | null) => void;
    updateStm32FirmwareVersion: (status: Stm32FirmwareVersionStatus | null) => void;
    updateSampleMetadataStatus: (status: SampleMetadataStatus | null) => void;
    updateDeviceHealthStatus: (status: DeviceHealthStatus | null) => void;
    updateCapabilitiesStatus: (status: BLECapabilitiesStatus | null) => void;
    updateLedBrightnessStatus: (status: LEDBrightnessStatus | null) => void;
    updateCardLogDetailStatus: (status: CardLogDetailStatus | null) => void;
    updateCardLogSettingsStatus: (status: CardLogSettingsStatus | null) => void;
    updateI2cConfigStatus: (status: I2cConfigStatus | null) => void;
}
interface UseBLEConnectionLifecycleReturn {
    monitoring: {
        health: LinkHealth;
        paused: MutableRefObject<boolean>;
        established: MutableRefObject<boolean>;
        queue: MutableRefObject<Promise<void>>;
    };
    recoveryNotice: string;
    recoveryAttempt: number;
    recoveryPending: boolean;
    cancelRecovery: () => void;
    connectionSessionRef: MutableRefObject<number>;
    connectToDevice: (device: BLEDeviceInfo) => Promise<void>;
    connectToRoutingId: (routingId: string, switchConfirmed?: boolean) => Promise<void>;
    cancelNfcRouting: () => Promise<void>;
    scanAndConnect: () => Promise<void>;
    cancelScan: () => Promise<void>;
    identifyDevice: (device: BLEDeviceInfo) => Promise<void>;
    disconnect: () => Promise<void>;
    setSensorNotificationsPaused: (paused: boolean) => Promise<void>;
    handleDisconnect: () => void;
    handleDeviceModeStatus: (status: DeviceModeStatus | null) => void;
    readRtcTimezoneFromAdapter: (adapter: IBLEAdapter, options?: {
        force?: boolean;
        shouldApply?: () => boolean;
    }) => Promise<number | null>;
    readCardLogControlFromAdapter: (adapter: IBLEAdapter) => Promise<CardLogControlStatus | null>;
}
export const useBLEConnectionLifecycle = ({ recoveryBlocked, adapterRef, connectionState, platformInfo, backgroundSensorDisplayActiveRef, lastSensorDataAtRef, rtcRefreshInFlightRef, setConnectionState, setConnectedDevice, setAvailableDevices, setIdentifyingDeviceId, setSensorData, setSensorFieldReceivedAt, setDataState, setLastSensorDataAt, setDeviceInfo, setStm32FirmwareVersion, setStm32FirmwareVersionLastReadAt, setSampleMetadataStatus, setSampleMetadataLastReadAt, setDeviceHealthStatus, setDeviceHealthLastReadAt, setCapabilitiesStatus, setCapabilitiesLastReadAt, setLedBrightnessStatus, setLedBrightnessSupported, setLedBrightnessBusy, setCardStatus, setCardStatusLastReadAt, setCardLogControlStatus, setCardLogControlSupported, setCardLogControlBusy, setCardLogDetailStatus, setCardLogDetailLastReadAt, setCardLogSettingsStatus, setCardLogSettingsLastReadAt, setCardLogSettingsBusy, setRtcTimeStatus, setDeviceModeStatus, setDeviceModeLastReadAt, setDeviceModeNotifyActive, setDeviceModeSupported, setI2cConfigStatus, setI2cConfigSupported, setI2cConfigBusy, setParseErrorStats, setError, publishTimelineSample, publishDisplaySample, clearDisplaySample, updateCardStatus, updateCardLogControlStatus, updateStm32FirmwareVersion, updateSampleMetadataStatus, updateDeviceHealthStatus, updateCapabilitiesStatus, updateLedBrightnessStatus, updateCardLogDetailStatus, updateCardLogSettingsStatus, updateI2cConfigStatus, }: UseBLEConnectionLifecycleOptions): UseBLEConnectionLifecycleReturn => {
    const { schedule, cancel, measured, waiting, stopIfDenied, notice } = useBLERecovery(recoveryBlocked);
    const [health] = useState(() => new LinkHealth());
    const source = useRef<string | null>(null);
    const established = useRef(false);
    const connectionSessionRef = useRef(0);
    const scanSessionRef = useRef(0);
    const connectionInFlightRef = useRef(false);
    const disconnectUncertainRef = useRef(false);
    const rtcRequestSeqRef = useRef(0);
    const sensorNotificationsPausedRef = useRef(false);
    const sensorNotificationTransitionRef = useRef<Promise<void>>(Promise.resolve());
    const { enqueueSensorUiUpdate, cancelPendingSensorUiUpdate, } = useSensorUiFrameCommit({
        lastSensorDataAtRef,
        setDataState,
        setConnectedDevice,
        onSensorDataCommitted: publishDisplaySample,
        onSensorDataCleared: clearDisplaySample,
    });
    const handleDisconnect = useCallback((nextState: BLEConnectionState = 'disconnected') => {
        source.current = null;
        established.current = false;
        if (nextState === 'uncertain')
            cancel();
        disconnectUncertainRef.current = nextState === 'uncertain';
        cancelPendingSensorUiUpdate();
        connectionSessionRef.current += 1;
        scanSessionRef.current += 1;
        rtcRequestSeqRef.current += 1;
        rtcRefreshInFlightRef.current = false;
        sensorNotificationsPausedRef.current = false;
        sensorNotificationTransitionRef.current = Promise.resolve();
        logBLEDebug(nextState === 'uncertain' ? 'Device disconnect unconfirmed' : 'Device disconnected');
        setConnectionState(nextState);
        setConnectedDevice(null);
        setAvailableDevices([]);
        setIdentifyingDeviceId(null);
        setSensorData(null);
        setSensorFieldReceivedAt({});
        lastSensorDataAtRef.current = null;
        setDataState('idle');
        setLastSensorDataAt(null);
        setDeviceInfo(null);
        setStm32FirmwareVersion(null);
        setStm32FirmwareVersionLastReadAt(null);
        setSampleMetadataStatus(null);
        setSampleMetadataLastReadAt(null);
        setDeviceHealthStatus(null);
        setDeviceHealthLastReadAt(null);
        setCapabilitiesStatus(null);
        setCapabilitiesLastReadAt(null);
        setLedBrightnessStatus(null);
        setLedBrightnessSupported(null);
        setLedBrightnessBusy(false);
        setCardStatus(null);
        setCardStatusLastReadAt(null);
        setCardLogControlStatus(null);
        setCardLogControlSupported(null);
        setCardLogControlBusy(false);
        setCardLogDetailStatus(null);
        setCardLogDetailLastReadAt(null);
        setCardLogSettingsStatus(null);
        setCardLogSettingsLastReadAt(null);
        setCardLogSettingsBusy(false);
        setRtcTimeStatus(EMPTY_RTC_TIME_STATUS);
        setDeviceModeNotifyActive(false);
        setI2cConfigStatus(null);
        setI2cConfigSupported(null);
        setI2cConfigBusy(false);
        setParseErrorStats(EMPTY_PARSE_ERROR_STATS);
    }, [
        cancelPendingSensorUiUpdate,
        cancel,
        lastSensorDataAtRef,
        rtcRefreshInFlightRef,
        setAvailableDevices,
        setCapabilitiesLastReadAt,
        setCapabilitiesStatus,
        setConnectedDevice,
        setConnectionState,
        setDataState,
        setDeviceHealthLastReadAt,
        setDeviceHealthStatus,
        setDeviceInfo,
        setDeviceModeNotifyActive,
        setI2cConfigBusy,
        setI2cConfigStatus,
        setI2cConfigSupported,
        setIdentifyingDeviceId,
        setLastSensorDataAt,
        setLedBrightnessBusy,
        setLedBrightnessStatus,
        setLedBrightnessSupported,
        setParseErrorStats,
        setRtcTimeStatus,
        setSampleMetadataLastReadAt,
        setSampleMetadataStatus,
        setCardLogControlBusy,
        setCardLogControlStatus,
        setCardLogControlSupported,
        setCardLogDetailLastReadAt,
        setCardLogDetailStatus,
        setCardLogSettingsBusy,
        setCardLogSettingsLastReadAt,
        setCardLogSettingsStatus,
        setCardStatus,
        setCardStatusLastReadAt,
        setSensorData,
        setSensorFieldReceivedAt,
        setStm32FirmwareVersion,
        setStm32FirmwareVersionLastReadAt
    ]);
    const handleSensorData = useCallback((event: SensorNotificationEvent) => {
        recordPerfEvent('useBLE.handleSensorData');
        const { changedField, receivedAt } = event;
        const documentHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const backgroundPipDisplayActive = documentHidden && backgroundSensorDisplayActiveRef.current;
        const displayUpdatesAllowed = !documentHidden || backgroundPipDisplayActive;
        if (changedField === 'windDirection' ||
            changedField === 'windSpeed' ||
            changedField === 'temperature') {
            health.receive(changedField, receivedAt);
            lastSensorDataAtRef.current = receivedAt;
            if (established.current && changedField === 'windSpeed')
                measured();
        }
        const receivedSample = health.currentSample(event);
        if (changedField === 'sensorStatus' && displayUpdatesAllowed) {
            setSensorData((current) => (current !== null &&
                current.nodeId === receivedSample.nodeId &&
                current.sensorStatus === receivedSample.sensorStatus &&
                current.statusProtocolVersion === receivedSample.statusProtocolVersion &&
                current.statusFlags === receivedSample.statusFlags &&
                current.serviceStatus === receivedSample.serviceStatus &&
                current.activeCause === receivedSample.activeCause &&
                current.ntcReadingStatus === receivedSample.ntcReadingStatus
                ? current
                : receivedSample));
        }
        if (changedField === 'windSpeed') {
            if (source.current)
                publishTimelineSample(receivedSample, source.current);
        }
        if (displayUpdatesAllowed) {
            enqueueSensorUiUpdate(receivedSample, changedField, receivedAt, backgroundPipDisplayActive && changedField === 'windSpeed', platformInfo?.platform === 'ios' ? health.telemetryReceivedAt : undefined);
        }
    }, [
        backgroundSensorDisplayActiveRef, health, platformInfo?.platform,
        enqueueSensorUiUpdate,
        lastSensorDataAtRef,
        measured,
        publishTimelineSample,
        setSensorData
    ]);
    const handleSensorStatus = useCallback((status: Pick<SensorData, 'nodeId' | 'sensorStatus' | 'statusProtocolVersion' | 'statusFlags' | 'serviceStatus' | 'activeCause' | 'ntcReadingStatus'>) => {
        synchronizeConnectedNodeId(setConnectedDevice, status.nodeId);
    }, [setConnectedDevice]);
    const handleDeviceModeStatus = useCallback((status: DeviceModeStatus | null) => {
        setDeviceModeStatus((current) => {
            if (current === null || status === null) {
                return current === status ? current : status;
            }
            return areDeviceModeStatusesEqual(current, status) ? current : status;
        });
        setDeviceModeLastReadAt(status ? Date.now() : null);
        if (status) {
            setDeviceModeSupported(true);
        }
    }, [setDeviceModeLastReadAt, setDeviceModeStatus, setDeviceModeSupported]);
    const readRtcTimezoneFromAdapter = useRtcTimezoneRead({
        rtcRefreshInFlightRef,
        rtcRequestSeqRef,
        setRtcTimeStatus,
    });
    const readCardLogControlFromAdapter = useCallback(async (adapter: IBLEAdapter): Promise<CardLogControlStatus | null> => {
        const session = connectionSessionRef.current;
        return readCardLogControlSafely(adapter, status => { if (session === connectionSessionRef.current)
            updateCardLogControlStatus(status); }, supported => { if (session === connectionSessionRef.current)
            setCardLogControlSupported(supported); });
    }, [setCardLogControlSupported, updateCardLogControlStatus]);
    useConnectedSensorMonitors({
        adapterRef, connectionState, platformInfo, lastSensorDataAtRef,
        setDataState, setParseErrorStats, setConnectedDevice,
    });
    const connectToDevice = useCallback(async function connect(device: BLEDeviceInfo, expectedRoutingId?: string, isRouteCurrent?: () => boolean, onRouteCancelFailure?: () => void, recoveryCurrent?: () => boolean): Promise<void> {
        if (!recoveryCurrent)
            cancel();
        const adapter = adapterRef.current;
        if (!adapter) {
            setError('BLEが初期化されていません');
            return;
        }
        if (disconnectUncertainRef.current || connectionInFlightRef.current ||
            (expectedRoutingId && isRouteCurrent?.() === false))
            return;
        established.current = false;
        connectionInFlightRef.current = true;
        scanSessionRef.current += 1;
        const connectionSession = ++connectionSessionRef.current;
        const isCurrentSession = () => connectionSessionRef.current === connectionSession;
        let accepted = false;
        const isRouteCancelled = () => (!accepted && recoveryCurrent?.() === false) ||
            (expectedRoutingId !== undefined && isRouteCurrent?.() === false);
        const abortCancelledRoute = async (linkMayBeActive: boolean) => {
            if (linkMayBeActive) {
                try {
                    await adapter.disconnect();
                }
                catch {
                    onRouteCancelFailure?.();
                    if (isCurrentSession()) {
                        handleDisconnect('uncertain');
                        setError('接続を中断できませんでした。BLE接続状態は不明です。切断を再試行してください');
                    }
                    return;
                }
            }
            if (isCurrentSession())
                handleDisconnect();
        };
        try {
            cancelPendingSensorUiUpdate();
            setError(null);
            setSensorData(null);
            setSensorFieldReceivedAt({});
            lastSensorDataAtRef.current = null;
            setLastSensorDataAt(null);
            setDataState('idle');
            setConnectedDevice(null);
            setDeviceInfo(null);
            setStm32FirmwareVersion(null);
            setStm32FirmwareVersionLastReadAt(null);
            setSampleMetadataStatus(null);
            setSampleMetadataLastReadAt(null);
            setDeviceHealthStatus(null);
            setDeviceHealthLastReadAt(null);
            setCapabilitiesStatus(null);
            setCapabilitiesLastReadAt(null);
            setLedBrightnessStatus(null);
            setLedBrightnessSupported(null);
            setLedBrightnessBusy(false);
            setCardStatus(null);
            setCardStatusLastReadAt(null);
            setCardLogControlStatus(null);
            setCardLogControlSupported(null);
            setCardLogControlBusy(false);
            setCardLogDetailStatus(null);
            setCardLogDetailLastReadAt(null);
            setCardLogSettingsStatus(null);
            setCardLogSettingsLastReadAt(null);
            setCardLogSettingsBusy(false);
            setRtcTimeStatus(EMPTY_RTC_TIME_STATUS);
            setDeviceModeStatus(null);
            setDeviceModeLastReadAt(null);
            setDeviceModeNotifyActive(false);
            setDeviceModeSupported(null);
            setI2cConfigStatus(null);
            setI2cConfigSupported(null);
            setI2cConfigBusy(false);
            setParseErrorStats(EMPTY_PARSE_ERROR_STATS);
            setConnectionState('connecting');
            sensorNotificationsPausedRef.current = false;
            if (platformInfo?.adapterType === 'Capacitor' && adapter.stopScan) {
                await adapter.stopScan();
                if (!isCurrentSession())
                    return;
                if (isRouteCancelled()) {
                    await abortCancelledRoute(false);
                    return;
                }
            }
            await adapter.connect(device.deviceId, (code) => {
                if (!isCurrentSession())
                    return;
                logBLEDebug('BLE disconnect callback', {
                    session: connectionSession, at: Date.now(), lastSampleAt: lastSensorDataAtRef.current,
                    paused: sensorNotificationsPausedRef.current, visibility: document.visibilityState,
                });
                const unexpected = established.current && !!device.deviceId;
                if (unexpected)
                    health.disconnected(true, code);
                handleDisconnect();
                if (unexpected) {
                    schedule(() => adapter.isEnabled(), async (current) => {
                        await connect(device, expectedRoutingId, undefined, undefined, current);
                        return established.current || disconnectUncertainRef.current;
                    });
                }
            });
            if (!isCurrentSession())
                return;
            if (isRouteCancelled()) {
                await abortCancelledRoute(true);
                return;
            }
            let verifiedSerial: string | null = null;
            if (expectedRoutingId) {
                const actualRoutingId = await readRouteIdentity(adapter, !!recoveryCurrent, () => isCurrentSession() && !isRouteCancelled());
                if (!isCurrentSession())
                    return;
                if (isRouteCancelled()) {
                    await abortCancelledRoute(true);
                    return;
                }
                if (actualRoutingId !== expectedRoutingId) {
                    if (actualRoutingId !== null)
                        cancel();
                    let disconnectFailed = false;
                    try {
                        await adapter.disconnect();
                    }
                    catch {
                        disconnectFailed = true;
                    }
                    if (isCurrentSession()) {
                        handleDisconnect(disconnectFailed ? 'uncertain' : 'disconnected');
                        if (disconnectFailed)
                            cancel();
                        setError(disconnectFailed
                            ? '本体のSN照合と切断を確認できませんでした。切断を再試行してください'
                            : actualRoutingId === null
                                ? '本体のSNを確認できないため、計測を開始していません'
                                : 'NFCタグのSNと本体のSNが一致しません。別の個体には接続していません');
                    }
                    return;
                }
                verifiedSerial = actualRoutingId.toUpperCase();
            }
            try {
                health.begin();
                source.current = device.deviceId;
                const notificationResult = await adapter.startSensorNotifications((event) => {
                    if (isCurrentSession() && !isRouteCancelled())
                        handleSensorData(event);
                }, (status) => {
                    if (isCurrentSession() && !isRouteCancelled())
                        handleSensorStatus(status);
                });
                if (!isCurrentSession())
                    return;
                if (isRouteCancelled()) {
                    await abortCancelledRoute(true);
                    return;
                }
                validateNotificationStartResult(notificationResult);
            }
            catch (notifyErr) {
                if (isRouteCancelled()) {
                    await abortCancelledRoute(true);
                    return;
                }
                if (recoveryCurrent)
                    stopIfDenied(notifyErr);
                const error = notifyErr instanceof Error
                    ? notifyErr
                    : new Error('センサー通知開始に失敗しました');
                if (isCurrentSession()) {
                    setError(normalizeBleUserMessage(error.message) || 'センサー通知開始に失敗しました');
                }
                let disconnectFailed = false;
                try {
                    await adapter.disconnect();
                }
                catch (disconnectError) {
                    console.error('通知開始失敗後の切断エラー:', disconnectError);
                    disconnectFailed = true;
                }
                if (isCurrentSession()) {
                    handleDisconnect(disconnectFailed ? 'uncertain' : 'disconnected');
                    if (disconnectFailed)
                        setError('通知開始と切断に失敗しました。BLE接続状態は不明です。切断を再試行してください');
                }
                return;
            }
            if (!isCurrentSession())
                return;
            const { deviceId, name, nodeId, rssi, routingId } = device;
            setConnectedDevice({ deviceId, name, nodeId, rssi, routingId });
            if (verifiedSerial)
                setDeviceInfo({ ...createEmptyDeviceInfo(), productSerial: verifiedSerial });
            setAvailableDevices([]);
            setDataState(lastSensorDataAtRef.current === null ? 'waiting' : 'live');
            accepted = true;
            established.current = true;
            health.connected(device.deviceId, async () => adapter.readLinkHistory
                ? withOptionalConnectionTimeout(adapter.readLinkHistory(), OPTIONAL_CONNECTION_TASK_TIMEOUT_MS, 'Link History')
                : null, isCurrentSession);
            if (health.fields.windSpeed === undefined)
                waiting();
            else
                measured();
            setConnectionState('connected');
            startOptionalConnectionInitialization({
                adapter,
                verifiedSerial,
                isCurrentSession,
                handleDeviceModeStatus,
                readRtcTimezoneStatus: () => readRtcTimezoneFromAdapter(adapter, { force: true, shouldApply: isCurrentSession }),
                setDeviceInfo,
                setStm32FirmwareVersionLastReadAt,
                setSampleMetadataLastReadAt,
                setDeviceHealthLastReadAt,
                setCapabilitiesLastReadAt,
                setCardStatusLastReadAt,
                setCardLogControlSupported,
                setCardLogDetailLastReadAt,
                setCardLogSettingsLastReadAt,
                setDeviceModeNotifyActive,
                setDeviceModeSupported,
                setI2cConfigSupported,
                updateStm32FirmwareVersion,
                updateSampleMetadataStatus,
                updateDeviceHealthStatus,
                updateCapabilitiesStatus,
                updateLedBrightnessStatus,
                updateCardStatus,
                updateCardLogControlStatus,
                updateCardLogDetailStatus,
                updateCardLogSettingsStatus,
                updateI2cConfigStatus,
            });
            logBLEDebug('Connected to:', device.name || device.deviceId);
        }
        catch (err) {
            if (!isCurrentSession())
                return;
            if (isRouteCancelled()) {
                await abortCancelledRoute(true);
                return;
            }
            if (recoveryCurrent)
                stopIfDenied(err);
            console.error('接続エラー:', err);
            if (expectedRoutingId) {
                try {
                    await adapter.disconnect();
                    handleDisconnect();
                }
                catch {
                    handleDisconnect('uncertain');
                    setError('NFC接続後の切断を確認できませんでした。切断を再試行してください');
                    return;
                }
            }
            setError(normalizeBleUserMessage(err instanceof Error ? err.message : '') || '接続に失敗しました');
            setConnectionState('disconnected');
            setDataState('idle');
            setConnectedDevice(null);
        }
        finally {
            connectionInFlightRef.current = false;
        }
    }, [
        adapterRef,
        cancel, health, measured, schedule, waiting, stopIfDenied,
        platformInfo?.adapterType,
        cancelPendingSensorUiUpdate,
        handleDisconnect,
        handleDeviceModeStatus,
        handleSensorData,
        handleSensorStatus,
        lastSensorDataAtRef,
        readRtcTimezoneFromAdapter,
        setAvailableDevices,
        setCapabilitiesLastReadAt,
        setCapabilitiesStatus,
        setConnectedDevice,
        setConnectionState,
        setDataState,
        setDeviceHealthLastReadAt,
        setDeviceHealthStatus,
        setDeviceInfo,
        setDeviceModeLastReadAt,
        setDeviceModeNotifyActive,
        setDeviceModeStatus,
        setDeviceModeSupported,
        setError,
        setI2cConfigBusy,
        setI2cConfigStatus,
        setI2cConfigSupported,
        setLastSensorDataAt,
        setLedBrightnessBusy,
        setLedBrightnessStatus,
        setLedBrightnessSupported,
        setParseErrorStats,
        setRtcTimeStatus,
        setSampleMetadataLastReadAt,
        setSampleMetadataStatus,
        setCardLogControlBusy,
        setCardLogControlStatus,
        setCardLogControlSupported,
        setCardLogDetailLastReadAt,
        setCardLogDetailStatus,
        setCardLogSettingsBusy,
        setCardLogSettingsLastReadAt,
        setCardLogSettingsStatus,
        setCardStatus,
        setCardStatusLastReadAt,
        setSensorData,
        setSensorFieldReceivedAt,
        setStm32FirmwareVersion,
        setStm32FirmwareVersionLastReadAt,
        updateCapabilitiesStatus,
        updateDeviceHealthStatus,
        updateI2cConfigStatus,
        updateLedBrightnessStatus,
        updateSampleMetadataStatus,
        updateCardLogDetailStatus,
        updateCardLogControlStatus,
        updateCardLogSettingsStatus,
        updateCardStatus,
        updateStm32FirmwareVersion
    ]);
    const { scanAndConnect: scan, cancelScan, identifyDevice } = useBLEDeviceDiscovery({
        adapterRef, platformInfo, scanSessionRef, connectionInFlightRef, disconnectUncertainRef, connectToDevice,
        connectionSessionRef, connectionState, setIdentifyingDeviceId, cancelRecovery: cancel,
        setAvailableDevices, setConnectionState, setError,
    });
    const disconnect = useManualDisconnect(health, adapterRef, established, connectionSessionRef, cancel, handleDisconnect, setError);
    const beforeSwitch = useCallback(() => { established.current = false; }, []);
    const { connectToRoutingId: route, cancelNfcRouting } = useBLENfcRouting({
        adapterRef, connectionInFlightRef, disconnectUncertainRef, platformInfo, cancelScan, connectToDevice,
        beforeSwitch, connectionSessionRef,
        handleDisconnect, setConnectionState, setError,
    });
    const setSensorNotificationsPaused = useSensorNotificationPauseController({
        adapterRef, connectionState, connectionSessionRef, pausedRef: sensorNotificationsPausedRef,
        health, transitionRef: sensorNotificationTransitionRef, cancelPendingSensorUiUpdate, lastSensorDataAtRef,
        handleSensorData, handleSensorStatus, setDataState, setError, setLastSensorDataAt,
        setSensorData, setSensorFieldReceivedAt,
    });
    const scanAndConnect = useCallback(() => { cancel(); return scan(); }, [cancel, scan]);
    const connectToRoutingId = useCallback((id: string, confirmed?: boolean) => {
        cancel();
        return route(id, confirmed);
    }, [cancel, route]);
    const cancelRecovery = useCallback(() => cancel(), [cancel]);
    return {
        monitoring: { health, paused: sensorNotificationsPausedRef, established, queue: sensorNotificationTransitionRef },
        recoveryAttempt: notice.attempt, recoveryNotice: notice.message, recoveryPending: notice.retrying, cancelRecovery,
        connectionSessionRef,
        cancelScan,
        connectToDevice,
        connectToRoutingId,
        cancelNfcRouting,
        disconnect,
        setSensorNotificationsPaused,
        handleDeviceModeStatus,
        handleDisconnect,
        identifyDevice,
        readRtcTimezoneFromAdapter,
        readCardLogControlFromAdapter,
        scanAndConnect,
    };
};
