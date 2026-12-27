import { useCallback, useEffect, useRef, useState } from 'react';
import type { BLEDeviceInfo, BLEConnectionState } from '../../hooks/useBLE';
import type { BLEPlatformInfo } from '../../services/ble';
import { useContinuousNativeBleScan } from './useContinuousNativeBleScan';

interface UseBleConnectionModalOptions {
  connectionState: BLEConnectionState;
  availableDevices: BLEDeviceInfo[];
  error: string | null;
  platformInfo: BLEPlatformInfo | null;
  scanAndConnect: () => Promise<void>;
  cancelScan: () => Promise<void>;
  connectToDevice: (device: BLEDeviceInfo) => Promise<void>;
  onReturnToNfc?: () => void;
}

/** Owns connection-dialog lifecycle without coupling dashboard layout to BLE scan timing. */
export const useBleConnectionModal = ({
  connectionState,
  availableDevices,
  error,
  platformInfo,
  scanAndConnect,
  cancelScan,
  connectToDevice,
  onReturnToNfc,
}: UseBleConnectionModalOptions) => {
  const [bleModalPresented, setBleModalPresented] = useState(false);
  const [showBLEModal, setShowBLEModal] = useState(false);
  const [dismissAfterConnection, setDismissAfterConnection] = useState(false);
  const returnToNfcOnClose = useRef(false);
  const {
    isContinuousNativeScanActive,
    beginContinuousNativeScan,
    stopContinuousNativeScan,
  } = useContinuousNativeBleScan({
    modalOpen: showBLEModal,
    connectionState,
    availableDeviceCount: availableDevices.length,
    error,
    platformInfo,
    scanAndConnect,
    cancelNativeScan: cancelScan,
  });

  const finishNfcReturn = useCallback(() => {
    if (!returnToNfcOnClose.current) return;
    returnToNfcOnClose.current = false;
    onReturnToNfc?.();
  }, [onReturnToNfc]);

  const handleBLEModalDismiss = useCallback(() => {
    stopContinuousNativeScan();
    setDismissAfterConnection(false);
    setShowBLEModal(false);
    finishNfcReturn();
  }, [finishNfcReturn, stopContinuousNativeScan]);

  const handleBleScanAndConnect = useCallback(() => {
    setDismissAfterConnection(true);
    beginContinuousNativeScan();
  }, [beginContinuousNativeScan]);

  const handleConnectToBleDevice = useCallback((device: BLEDeviceInfo) => {
    setDismissAfterConnection(true);
    stopContinuousNativeScan();
    // The connection owner reserves this selection synchronously and awaits
    // native scan shutdown; do not add a second asynchronous selection here.
    void connectToDevice(device);
  }, [connectToDevice, stopContinuousNativeScan]);

  const openConnectionDetails = useCallback(() => {
    setBleModalPresented(true);
    setShowBLEModal(true);
  }, []);

  const handleStatusCardClick = useCallback(() => {
    openConnectionDetails();
    if (connectionState === 'disconnected') handleBleScanAndConnect();
  }, [connectionState, handleBleScanAndConnect, openConnectionDetails]);

  const handleOpenFromNfc = useCallback(() => {
    returnToNfcOnClose.current = true;
    handleStatusCardClick();
  }, [handleStatusCardClick]);

  useEffect(() => {
    if (!showBLEModal || !dismissAfterConnection || connectionState !== 'connected') return;

    stopContinuousNativeScan();
    setDismissAfterConnection(false);
    setShowBLEModal(false);
    finishNfcReturn();
  }, [connectionState, dismissAfterConnection, finishNfcReturn, showBLEModal, stopContinuousNativeScan]);

  return {
    bleModalPresented,
    showBLEModal,
    isContinuousNativeScanActive,
    handleBLEModalDismiss,
    handleBleScanAndConnect,
    handleConnectToBleDevice,
    handleStatusCardClick,
    openConnectionDetails,
    handleOpenFromNfc,
  };
};
