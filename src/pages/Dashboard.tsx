import { IonContent, IonPage } from '@ionic/react';
import { useCallback, useEffect, useState, useRef, useMemo } from 'react';
import { ChevronLeft, ChevronRight, FlipVertical2, Menu, } from 'lucide-react';
import type { SettingsCategory } from '../components/ble-settings/types';
import { UsbConnectionCard } from './dashboard/UsbConnectionCard';
import { useUsb } from '../hooks/useUsb';
import { useBLE } from '../hooks/useBLE';
import { windPipMeasurementNotice } from '../services/ble/deviceStatus';
import { useLogRecording } from '../hooks/logging/useLogRecording';
import MetricsGrid from '../components/MetricsGrid';
import { HeaderBrand } from './dashboard/HeaderBrand';
import { InputMode } from '../components/controls/inputMode';
import { LogRecordingCard } from '../components/LogRecordingCard';
import MemoryMonitor from '../components/MemoryMonitor';
import InitialFirmwareSetupEntry from '../components/InitialFirmwareSetupEntry';
import { ControlIconButton } from '../components/controls';
import { GaugeSlide, WindRoseGaugeSlide, ChartSlide } from '../components/slides';
import { resolveWindRoseDataFreshness } from '../components/charts/windRoseDataFreshness';
import { resolveWindRoseThemeVariant } from '../components/charts/windRoseTheme';
import { type GaugeType, type ChartType, type TimeScale, type GaugeChartRef, type LineChartRef, type ChartScaleMode } from '../components/charts';
import { Swiper, SwiperSlide } from 'swiper/react';
import type { Swiper as SwiperType } from 'swiper';
import { DEFAULT_ULSA_THEME_ID, getUlsaThemeIdFromIndex, getUlsaThemeIndex, isUlsaThemeIndex, persistUlsaThemePreference, readUlsaThemePreference, themes, } from '../constants/themes';
import { getNextWindSpeedUnit, readWindSpeedUnitPreference, storeWindSpeedUnitPreference, type WindSpeedUnit, } from '../utils/windSpeedConverter';
import { shouldRenderMemoryMonitor } from './dashboardVisibility';
import { useDashboardOrientationFlip } from './dashboard/useDashboardOrientationFlip';
import { useNativeScreenMetrics } from './dashboard/useNativeScreenMetrics';
import { useSettingsDrawerSwipe } from './dashboard/useSettingsDrawerSwipe';
import { useThemeBackgroundSync } from './dashboard/useThemeBackgroundSync';
import { useBleConnectionModal } from './dashboard/useBleConnectionModal';
import { useDashboardNfc } from './dashboard/useDashboardNfc';
import { useCardRecordingState } from './dashboard/cardRecordingState';
import { DashboardConnectionDetails, DashboardConnectionStatus } from './dashboard/DashboardConnectionStatus';
import { DashboardUpdateNotices } from './dashboard/DashboardUpdateNotices';
import { useConnectedFirmwareNotices } from '../hooks/useFirmwareUpdateNotices';
import { useBLEBackgroundNotificationPolicy } from './dashboard/useBLEBackgroundNotificationPolicy';
import { updateCarouselAutoHeight } from './dashboard/swiperRuntime';
import { recordPerfEvent } from '../utils/renderPerfDiagnostics';
import { getNextChartScaleMode } from './dashboard/chartScaleCycle';
import { moveDashboardCarousel } from './dashboard/dashboardCarouselNavigation';
import { CHART_SLIDE_INDEX, GAUGE_SLIDE_INDEX, NOOP_DISPLAY_SUBSCRIPTION, NOOP_SENSOR_NOTIFICATION_TRANSITION, NOOP_TIMELINE_SUBSCRIPTION, resolveDashboardDataSource, SensorDataBoundary, WIND_ROSE_SLIDE_INDEX } from './dashboard/dashboardSensorBoundary';
import { DASHBOARD_SWIPER_A11Y, DASHBOARD_SWIPER_KEYBOARD, DASHBOARD_SWIPER_MODULES, useCarouselSpeed } from './dashboard/dashboardSwiperOptions';
import 'swiper/css';
import 'swiper/css/pagination';
import 'swiper/css/navigation';
import './Dashboard.css';
import { useDebugTelemetry } from './dashboard/useDebugTelemetry';
import { reportPreferenceWrite } from '../utils/preferenceNotice';
import { PreferenceNotice } from './dashboard/PreferenceNotice';
import { recoverablePanel } from './dashboard/PanelRecovery';
const BLEModal = recoverablePanel('接続画面', () => import('../components/BLEModal'));
const BLESettingsDrawerBridge = recoverablePanel('設定', () => import('../components/BLESettingsDrawerBridge'));
const Dashboard: React.FC = () => {
    recordPerfEvent('Dashboard.render');
    useNativeScreenMetrics();
    const [setupVisible, setSetupVisible] = useState(true);
    const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
    const [settingsEntry, setSettingsEntry] = useState<'overview' | 'nfc' | 'firmware'>('overview');
    const returnToNfc = useCallback(() => {
        setSettingsEntry('nfc');
        setShowSettingsDrawer(true);
    }, []);
    const [windPipActivityActive, setWindPipActivityActive] = useState(false);
    const [category, setCategory] = useState<SettingsCategory>('overview');
    const ble = useBLE({ diagnosticsActive: showSettingsDrawer, diagnosticPage: showSettingsDrawer ? category : undefined,
        backgroundSensorDisplayActive: windPipActivityActive });
    const bleConnectionState = ble.connectionState;
    const scanAndConnect = ble.scanAndConnect;
    const setCardLoggingOnDevice = ble.setCardLogging;
    const { bleModalPresented, showBLEModal, isContinuousNativeScanActive, handleBLEModalDismiss, handleBleScanAndConnect, handleConnectToBleDevice, handleStatusCardClick, openConnectionDetails, handleOpenFromNfc, } = useBleConnectionModal({
        connectionState: bleConnectionState,
        availableDevices: ble.availableDevices,
        error: ble.error,
        platformInfo: ble.platformInfo,
        scanAndConnect,
        cancelScan: ble.cancelScan,
        connectToDevice: ble.connectToDevice,
        onReturnToNfc: returnToNfc,
    });
    const firmwareNotices = useConnectedFirmwareNotices(ble);
    const commitSettingsDrawerClose = useCallback(() => {
        setShowSettingsDrawer(false);
        setCategory('overview');
        setSettingsEntry('overview');
    }, []);
    const gaugeChartRef = useRef<GaugeChartRef>(null);
    const lineChartRef = useRef<LineChartRef>(null);
    const usb = useUsb(bleConnectionState === 'disconnected' && !showBLEModal && !ble.recoveryPending);
    const connectionState = usb.active ? usb.connected ? 'connected' : 'connecting' : ble.connectionState;
    const dataState = usb.active ? usb.phase === 'live' ? 'live' : usb.phase === 'stale' ? 'stale' : 'waiting' : ble.dataState;
    const dataSource = resolveDashboardDataSource(connectionState, dataState);
    const subscribeDisplay = usb.active ? usb.subscribeDisplaySamples : ble.subscribeDisplaySamples;
    const subscribeTimeline = usb.active ? usb.subscribeTimelineSamples : ble.subscribeTimelineSamples;
    const [selectedChart, setSelectedChart] = useState<ChartType>('windSpeed');
    const [selectedGauge, setSelectedGauge] = useState<GaugeType>('windSpeed');
    const [windSpeedUnit, setWindSpeedUnit] = useState<WindSpeedUnit>(readWindSpeedUnitPreference);
    const carouselSpeed = useCarouselSpeed();
    const [swiperInstance, setSwiperInstance] = useState<SwiperType | null>(null);
    const [activeIndex, setActiveIndex] = useState(WIND_ROSE_SLIDE_INDEX);
    const [chartScaleMode, setChartScaleMode] = useState<ChartScaleMode>('fixed');
    const [timeScale, setTimeScale] = useState<TimeScale>('1m');
    const [currentThemeId, setCurrentThemeId] = useState(() => {
        try {
            return readUlsaThemePreference(window.localStorage);
        }
        catch {
            return DEFAULT_ULSA_THEME_ID;
        }
    });
    const currentTheme = getUlsaThemeIndex(currentThemeId);
    const showMemoryMonitor = import.meta.env.VITE_MEMORY_DEBUG === '1';
    const activeIndexRef = useRef(activeIndex);
    const { flipButtonLabel, isUpsideDown, toggleFlip, compassScreenRotationDegrees, swiperTouchRatio, } = useDashboardOrientationFlip(swiperInstance);
    const inputMode = useMemo(() => ({
        flipped: isUpsideDown, light: !!themes[currentTheme].isLight,
    }), [currentTheme, isUpsideDown]);
    const moveCarousel = (offset: -1 | 1) => moveDashboardCarousel(swiperInstance, offset);
    useThemeBackgroundSync({
        gradient: themes[currentTheme].gradient,
        isLight: Boolean(themes[currentTheme].isLight),
        themeId: currentThemeId,
    });
    const handleThemeChange = useCallback((themeIndex: number) => {
        if (!isUlsaThemeIndex(themeIndex))
            return;
        const themeId = getUlsaThemeIdFromIndex(themeIndex);
        if (!themeId)
            return;
        setCurrentThemeId(themeId);
        try {
            persistUlsaThemePreference(window.localStorage, themeId);
            reportPreferenceWrite('theme', true);
        }
        catch {
            reportPreferenceWrite('theme', false);
        }
    }, []);
    useEffect(() => {
        activeIndexRef.current = activeIndex;
    }, [activeIndex]);
    const [windSpeedMax, setWindSpeedMax] = useState(5);
    const [temperatureMax, setTemperatureMax] = useState(35);
    const [soundSpeedMax, setSoundSpeedMax] = useState(360);
    const handleMaxChange = useCallback((gauge: GaugeType, value: number) => {
        switch (gauge) {
            case 'windSpeed':
                setWindSpeedMax(value);
                break;
            case 'temperature':
                setTemperatureMax(value);
                break;
            case 'soundSpeed':
                setSoundSpeedMax(value);
                break;
        }
    }, []);
    const handleChartScaleCycle = useCallback(() => {
        setChartScaleMode((previous) => getNextChartScaleMode(selectedChart, previous));
    }, [selectedChart]);
    const handleWindPipRestore = useCallback(() => {
        swiperInstance?.slideTo(WIND_ROSE_SLIDE_INDEX);
        setActiveIndex(WIND_ROSE_SLIDE_INDEX);
    }, [swiperInstance]);
    useEffect(() => {
        setChartScaleMode('fixed');
    }, [selectedChart]);
    const { card, hasConnected, cardKnownStopped } = useCardRecordingState(ble);
    const logRecording = useLogRecording({
        capabilitiesStatus: ble.capabilitiesStatus,
        deviceId: usb.active ? usb.deviceId : ble.connectedDevice?.deviceId,
        usbRate: usb.active ? usb.sample?.hz ?? 0 : undefined,
        connectionState,
        windUnavailable: dataState !== 'live' || (!usb.active && ble.linkStatus?.missing.includes('windSpeed')),
        cardUnknown: !usb.active && hasConnected && !cardKnownStopped && !ble.cardLogDetailStatus && !ble.cardLogControlStatus && !ble.cardStatus,
        subscribeTimelineSamples: subscribeTimeline ?? NOOP_TIMELINE_SUBSCRIPTION,
        ...card,
        cardLogOperationBusy: ble.cardLogControlBusy,
        setCardLoggingOnDevice,
    });
    const nfc = useDashboardNfc(ble, handleBLEModalDismiss, logRecording.browserLogStatus.active, usb.active);
    useDebugTelemetry(ble, logRecording.browserLogStatus);
    const cardPipLogStatus = logRecording.recordingDestinations.find(item => item.destination === 'card');
    const appPipLogStatus = logRecording.recordingDestinations.find(item => item.destination === 'browser');
    const handleWindPipActivityChange = useCallback((active: boolean) => {
        setWindPipActivityActive(active);
    }, []);
    const maintenanceCritical = ble.deviceResetBusy ||
        ble.i2cConfigBusy ||
        ble.otaControlBusy ||
        ble.stm32UpdateControlBusy ||
        Boolean(ble.otaControlStatus?.portalActive || ble.otaControlStatus?.updating) ||
        Boolean(ble.stm32UpdateControlStatus?.portalActive || ble.stm32UpdateControlStatus?.updating);
    useBLEBackgroundNotificationPolicy({
        connectionState: ble.connectionState,
        appLogActive: logRecording.browserLogStatus.active,
        pipActive: windPipActivityActive,
        maintenanceCritical,
        setSensorNotificationsPaused: ble.setSensorNotificationsPaused ?? NOOP_SENSOR_NOTIFICATION_TRANSITION,
    });
    const cycleWindSpeedUnit = useCallback(() => {
        setWindSpeedUnit((previousUnit) => {
            const nextUnit = getNextWindSpeedUnit(previousUnit);
            storeWindSpeedUnitPreference(nextUnit);
            return nextUnit;
        });
    }, []);
    const commitSettingsDrawerOpen = useCallback(() => {
        setShowSettingsDrawer(true);
    }, []);
    const { openHandlers: settingsDrawerSwipeHandlers, panelHandlers: settingsDrawerPanelHandlers, requestOpen: openSettingsDrawer, requestClose: closeSettingsDrawer, isPresented: settingsDrawerPresented, isInteracting: settingsDrawerIsInteracting, progress: settingsDrawerProgress, offsetPx: settingsDrawerOffsetPx, transitionMs: settingsDrawerTransitionMs, } = useSettingsDrawerSwipe({
        enabled: !showBLEModal,
        isOpen: showSettingsDrawer,
        isUpsideDown,
        onOpen: commitSettingsDrawerOpen,
        onClose: commitSettingsDrawerClose,
    });
    useEffect(() => {
        const keyboard = swiperInstance?.keyboard;
        if (!keyboard?.enabled || !(settingsDrawerPresented || showBLEModal))
            return;
        keyboard.disable();
        return () => {
            if (!swiperInstance?.destroyed)
                keyboard.enable();
        };
    }, [swiperInstance, settingsDrawerPresented, showBLEModal]);
    const covered = showSettingsDrawer && !settingsDrawerIsInteracting;
    const dashboardContentClassName = [
        'dashboard-content',
        'ion-no-padding',
        `${currentThemeId}-theme`,
        settingsDrawerPresented ? 'settings-drawer-open' : ''
    ].filter(Boolean).join(' ');
    const resizeActiveSlideChart = useCallback((index = activeIndexRef.current) => {
        if (index === GAUGE_SLIDE_INDEX) {
            gaugeChartRef.current?.resize();
            return;
        }
        if (index === CHART_SLIDE_INDEX) {
            lineChartRef.current?.resize();
        }
    }, []);
    const syncCarouselHeight = useCallback((swiper = swiperInstance) => {
        if (!swiper)
            return;
        requestAnimationFrame(() => {
            updateCarouselAutoHeight(swiper);
        });
    }, [swiperInstance]);
    useEffect(() => {
        const resizeTimeout = setTimeout(() => {
            resizeActiveSlideChart();
        }, 500);
        const handleResize = () => {
            resizeActiveSlideChart();
            syncCarouselHeight();
        };
        window.addEventListener('resize', handleResize);
        return () => {
            clearTimeout(resizeTimeout);
            window.removeEventListener('resize', handleResize);
        };
    }, [resizeActiveSlideChart, syncCarouselHeight]);
    return (<InputMode.Provider value={inputMode}>
    <IonPage style={{ background: themes[currentTheme].gradient } as React.CSSProperties}>
      {!showBLEModal && !showSettingsDrawer && shouldRenderMemoryMonitor(import.meta.env.DEV, showMemoryMonitor) && (<div className="memory-monitor-wrapper">
          <MemoryMonitor />
        </div>)}
      <IonContent className={dashboardContentClassName} style={{
            '--background': themes[currentTheme].gradient,
            '--dashboard-gradient': themes[currentTheme].gradient,
            '--accent-color': themes[currentTheme].accentColor,
            '--padding-top': '0px',
            '--padding-bottom': '0px',
            '--padding-start': '0px',
            '--padding-end': '0px',
        } as React.CSSProperties}>
        <div className="dashboard-shell" data-testid="dashboard-shell" aria-hidden={showSettingsDrawer ? true : undefined} inert={showSettingsDrawer ? true : undefined} {...settingsDrawerSwipeHandlers}>
          
          <div className="header-logo-container">
            <ControlIconButton className="settings-menu-button" onClick={openSettingsDrawer} title="設定メニューを開く" aria-label="設定メニューを開く" aria-expanded={showSettingsDrawer} aria-controls="ble-settings-drawer-panel" tone="neutral">
              <Menu className="ulsa-icon" size={28} strokeWidth={1.8} aria-hidden="true"/>
            </ControlIconButton>
            <ControlIconButton className={`flip-button ${isUpsideDown ? 'active' : ''}`} onClick={toggleFlip} title={flipButtonLabel} aria-label={flipButtonLabel} selectionState={isUpsideDown ? 'on' : 'off'} tone={isUpsideDown ? 'accent' : 'neutral'}>
              <FlipVertical2 className="ulsa-icon" size={21} strokeWidth={1.8} aria-hidden="true"/>
            </ControlIconButton>
            <HeaderBrand light={themes[currentTheme]?.isLight}/>
          </div>

          <DashboardUpdateNotices firmwareNotices={firmwareNotices} ble={ble} usb={usb} nfcAvailable={nfc.panelProps.available} defer={setupVisible || settingsDrawerPresented || showBLEModal || nfc.panelProps.busy
            || logRecording.logButtonActive || !!logRecording.logOperationBusy || !!ble.recoveryPending} onOpenUpdate={() => { setSettingsEntry('firmware'); openSettingsDrawer(); }}/>

          {usb.active || (usb.supported && bleConnectionState === 'disconnected' && !showBLEModal && !ble.recoveryPending
            && !logRecording.logButtonActive && !nfc.routeNotice && !ble.recoveryNotice) ? (<UsbConnectionCard usb={usb} onBle={handleStatusCardClick} onDisconnect={() => {
                if (!logRecording.browserLogStatus.active || window.confirm('アプリへの記録を終了してUSBを切断しますか？'))
                    usb.disconnect();
            }}/>) : (<DashboardConnectionStatus ble={ble} routeNotice={nfc.routeNotice} onStatusClick={ble.recoveryPending ? openConnectionDetails : handleStatusCardClick} onOpenNfcSettings={() => {
                setSettingsEntry('nfc');
                openSettingsDrawer();
            }}/>)}

          <LogRecordingCard active={logRecording.logButtonActive} disabled={logRecording.logButtonDisabled} hasError={logRecording.recordingHasError} modeLabel={logRecording.logRecordingModeLabel} elapsedLabel={logRecording.recordingElapsedLabel} actionTitle={logRecording.logButtonTitle} wired={usb.active} cardHint={usb.active ? 'BLE専用' : card.cardHint} recordingNotice={logRecording.recordingNotice} interrupted={(logRecording.browserLogStatus.interruptionCount ?? 0) > 0} destinations={logRecording.recordingDestinations} canChangeDestinations={logRecording.canChangeLogRecordingMode} onToggleDestination={logRecording.toggleLogRecordingDestination} onToggle={logRecording.toggleLogRecording}/>

          <SensorDataBoundary dataSource={dataSource} subscribeDisplaySamples={subscribeDisplay ?? NOOP_DISPLAY_SUBSCRIPTION} subscribeTimelineSamples={subscribeTimeline ?? NOOP_TIMELINE_SUBSCRIPTION} lineChartRef={lineChartRef} reactiveValues={(!covered && activeIndex === WIND_ROSE_SLIDE_INDEX) || windPipActivityActive}>
            {({ values: sensorValues, bufferRefs, lastDebugLogTime, displayUpdateRef, getPresentationValues, subscribePresentationValues, subscribeUnchangedDisplay }) => {
            const windRoseDataFreshness = resolveWindRoseDataFreshness({
                isConnected: connectionState === 'connected',
                windSpeedReceivedAt: displayUpdateRef.current?.standardFieldReceivedAt.windSpeed,
                windDirectionReceivedAt: displayUpdateRef.current?.standardFieldReceivedAt.windDirection,
            });
            const roseActive = activeIndex === WIND_ROSE_SLIDE_INDEX;
            const hideWind = roseActive && windRoseDataFreshness.dataState !== 'live';
            return <>
          <div className={`carousel-wrapper${activeIndex === CHART_SLIDE_INDEX ? ' chart-slide-active' : ''}`}>
            {activeIndex > 0 && (<ControlIconButton className="carousel-nav prev" aria-label="前のカルーセルを表示" disabled={!swiperInstance || swiperInstance.destroyed} onClick={() => moveCarousel(-1)}>
                <ChevronLeft className="ulsa-icon" size={22} strokeWidth={1.9} aria-hidden="true"/>
              </ControlIconButton>)}
            <Swiper modules={DASHBOARD_SWIPER_MODULES} speed={carouselSpeed} spaceBetween={20} slidesPerView={1} autoHeight observer observeParents dir="ltr" touchRatio={swiperTouchRatio} initialSlide={activeIndex} pagination={{ clickable: true, el: '.carousel-pagination' }} keyboard={DASHBOARD_SWIPER_KEYBOARD} a11y={DASHBOARD_SWIPER_A11Y} onSwiper={(swiper) => {
                    setSwiperInstance(swiper);
                    const nextIndex = swiper.activeIndex;
                    setActiveIndex(nextIndex);
                    requestAnimationFrame(() => {
                        resizeActiveSlideChart(nextIndex);
                        updateCarouselAutoHeight(swiper);
                    });
                }} onSlideChange={(swiper) => {
                    const nextIndex = swiper.activeIndex;
                    setActiveIndex(nextIndex);
                    requestAnimationFrame(() => {
                        resizeActiveSlideChart(nextIndex);
                        updateCarouselAutoHeight(swiper);
                    });
                }} className="main-swiper">
              
              <SwiperSlide dir="ltr">
                <WindRoseGaugeSlide isActive={activeIndex === WIND_ROSE_SLIDE_INDEX} drawingPaused={covered} screenRotationDegrees={compassScreenRotationDegrees} isUlsaConnected={connectionState === 'connected'} directionAvailable={sensorValues.windDirection !== null} windSpeed={sensorValues.windSpeed} windSpeedUnit={windSpeedUnit} windDirectionContinuous={sensorValues.windDirectionContinuous} temperature={sensorValues.temperature} soundSpeed={sensorValues.soundSpeed} headingSpeed={sensorValues.headingSpeed} windSpeedAverage10m={sensorValues.windSpeedAverage10m} cardLogState={cardPipLogStatus?.state ?? 'disabled'} cardLogDetail={cardPipLogStatus?.detail} appLogState={appPipLogStatus?.state ?? 'disabled'} appLogDetail={appPipLogStatus?.detail} sampleTimestampMs={windRoseDataFreshness.sampleTimestampMs} telemetryReceivedAt={displayUpdateRef.current?.telemetryReceivedAt} subscribeUnchangedDisplay={subscribeUnchangedDisplay} measurementNotice={ble.platformInfo?.platform === 'ios'
                    ? windPipMeasurementNotice(ble.sensorData) : undefined} themeVariant={resolveWindRoseThemeVariant(currentTheme)} dataState={windRoseDataFreshness.dataState} onUnitCycle={cycleWindSpeedUnit} onRequestActivate={handleWindPipRestore} onPipActivityChange={handleWindPipActivityChange}/>
              </SwiperSlide>

              
              <SwiperSlide dir="ltr">
                <GaugeSlide isActive={activeIndex === GAUGE_SLIDE_INDEX} hasLiveData={dataSource === 'live'} selectedGauge={selectedGauge} onGaugeChange={setSelectedGauge} windSpeed={sensorValues.windSpeed} windSpeedUnit={windSpeedUnit} temperature={sensorValues.temperature} soundSpeed={sensorValues.soundSpeed} windDirectionContinuous={sensorValues.windDirectionContinuous} onUnitCycle={cycleWindSpeedUnit} gaugeChartRef={gaugeChartRef} themeIndex={currentTheme} windSpeedMax={windSpeedMax} temperatureMax={temperatureMax} soundSpeedMax={soundSpeedMax} onMaxChange={handleMaxChange} subscribeDisplaySamples={covered ? NOOP_DISPLAY_SUBSCRIPTION : subscribeDisplay}/>
              </SwiperSlide>

              
              <SwiperSlide dir="ltr">
                <ChartSlide isActive={activeIndex === CHART_SLIDE_INDEX} drawingPaused={covered} selectedChart={selectedChart} windSpeedUnit={windSpeedUnit} onChartChange={setSelectedChart} timeScale={timeScale} onTimeScaleChange={setTimeScale} chartScaleMode={chartScaleMode} onScaleModeCycle={handleChartScaleCycle} bufferRefs={bufferRefs} lastDebugLogTime={lastDebugLogTime} lineChartRef={lineChartRef} themeIndex={currentTheme} onInlineLayoutRestored={syncCarouselHeight}/>
              </SwiperSlide>
            </Swiper>
            {activeIndex < CHART_SLIDE_INDEX && (<ControlIconButton className="carousel-nav next" aria-label="次のカルーセルを表示" disabled={!swiperInstance || swiperInstance.destroyed} onClick={() => moveCarousel(1)}>
                <ChevronRight className="ulsa-icon" size={22} strokeWidth={1.9} aria-hidden="true"/>
              </ControlIconButton>)}
            
            <div className="carousel-pagination"></div>
          </div>

          
          <MetricsGrid windSpeed={hideWind ? null : sensorValues.windSpeed} windSpeedAverage10m={sensorValues.windSpeedAverage10m} windSpeedUnit={windSpeedUnit} windDirection={hideWind ? null : sensorValues.windDirection} headingSpeed={sensorValues.headingSpeed} temperature={sensorValues.temperature} soundSpeed={sensorValues.soundSpeed} bufferRefs={bufferRefs} drawingPaused={covered} getPresentationValues={roseActive ? undefined : getPresentationValues} subscribePresentationValues={roseActive ? undefined : subscribePresentationValues}/>
              </>;
        }}
          </SensorDataBoundary>

          {false}

          
          {bleModalPresented && (<BLEModal active={showBLEModal} close={handleBLEModalDismiss}>
              {Panel => <Panel isOpen={showBLEModal} connectionDetails={<DashboardConnectionDetails ble={ble} routeNotice={nfc.routeNotice}/>} onDismiss={handleBLEModalDismiss} connectionState={ble.connectionState} dataState={ble.dataState} connectedDevice={ble.connectedDevice} productSerial={ble.deviceInfo?.productSerial} availableDevices={ble.availableDevices} identifyingDeviceId={ble.identifyingDeviceId} error={ble.error} isSupported={ble.isSupported} platformInfo={ble.platformInfo} themeGradient={themes[currentTheme].gradient} themeIsLight={Boolean(themes[currentTheme]?.isLight)} isContinuousNativeScanActive={isContinuousNativeScanActive} onScanAndConnect={() => {
                    if (ble.platformInfo?.adapterType !== 'WebBluetooth' || logRecording.confirmSelection())
                        handleBleScanAndConnect();
                }} onConnectToDevice={device => {
                    if (logRecording.confirmSelection(device.deviceId))
                        handleConnectToBleDevice(device);
                }} onIdentifyDevice={ble.identifyDevice} onDisconnect={() => {
                    if (!logRecording.browserLogStatus.active || window.confirm('切断中はアプリに記録できません。別の本体に接続すると今の記録が終了します。切断しますか？'))
                        void ble.disconnect();
                }} onClearError={ble.clearError}/>}
            </BLEModal>)}
        </div>
        {settingsDrawerPresented && (<BLESettingsDrawerBridge active={showSettingsDrawer} close={commitSettingsDrawerClose}>
            {Panel => <Panel isOpen={settingsDrawerPresented} initialCategory={settingsEntry} onCategoryChange={setCategory} firmwareNotices={firmwareNotices} nfc={{ ...nfc.panelProps, onOpenBle: () => { commitSettingsDrawerClose(); handleOpenFromNfc(); } }} isModalActive={showSettingsDrawer} entryMode={settingsDrawerIsInteracting ? 'interactive' : 'settled'} interactionProgress={settingsDrawerProgress} interactionOffsetPx={settingsDrawerOffsetPx} interactionTransitionMs={settingsDrawerTransitionMs} panelGestureHandlers={settingsDrawerPanelHandlers} onDismiss={closeSettingsDrawer} isUpsideDown={isUpsideDown} ble={ble} browserLog={logRecording} currentThemeIndex={currentTheme} themeGradient={themes[currentTheme].gradient} themeIsLight={Boolean(themes[currentTheme]?.isLight)} onThemeChange={handleThemeChange}/>}
          </BLESettingsDrawerBridge>)}
        <PreferenceNotice />
        <InitialFirmwareSetupEntry onVisibilityChange={setSetupVisible} ble={ble} onPresent={commitSettingsDrawerClose}/>
      </IonContent>
    </IonPage>
    </InputMode.Provider>);
};
export default Dashboard;
