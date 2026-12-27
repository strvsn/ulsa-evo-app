import type { BrowserLogExportPlan, BrowserLogPreparedArchive, BrowserLogStatus, LogRecordingMode } from '../../services/browserLog';
import type { BLEConnectionState, TimelineSampleListener } from '../ble/types';
import type { LogRecordingDestination, LogRecordingDestinationStatus } from './logRecordingVisuals';
import type { WindNotifyLimit } from './browserLogCadence';

export interface UseLogRecordingOptions {
  deviceId?: string;
  usbRate?: number;
  capabilitiesStatus?: WindNotifyLimit | null;
  windUnavailable?: boolean;
  cardUnknown?: boolean;
  connectionState: BLEConnectionState;
  subscribeTimelineSamples: (listener: TimelineSampleListener) => () => void;
  cardLoggingActive: boolean;
  cardAvailable: boolean;
  cardLogErrorActive: boolean;
  cardActivityNotice?: string;
  cardStopReasonCode?: number | null;
  cardLogOperationBusy: boolean;
  cardLogButtonDisabled: boolean;
  cardLogButtonTitle: string;
  setCardLoggingOnDevice: (enabled: boolean) => Promise<void>;
}

export interface BrowserLogNextExportBatch {
  sessionId: string | null;
  batchIndex: number;
  batchCount: number;
  createdAt: number;
  plan: BrowserLogExportPlan;
}

export interface UseLogRecordingReturn {
  logRecordingMode: LogRecordingMode;
  setLogRecordingMode: (mode: LogRecordingMode) => void;
  toggleLogRecordingDestination: (destination: LogRecordingDestination) => void;
  logRecordingModeLabel: string;
  canChangeLogRecordingMode: boolean;
  browserLogIntervalMs: number;
  usbRate?: number;
  setBrowserLogIntervalMs: (intervalMs: number) => boolean;
  recordingNotice: string;
  confirmSelection: (device?: string) => boolean;
  browserLogStatus: BrowserLogStatus;
  browserLogExportBusy: boolean;
  browserLogExportDisabled: boolean;
  browserLogExportTitle: string;
  browserLogPreparedArchive: BrowserLogPreparedArchive | null;
  browserLogNextExportBatch: BrowserLogNextExportBatch | null;
  browserLogExportNotice: string | null;
  browserLogExportError: string | null;
  browserLogMaintenanceOperation: 'refresh' | 'delete-all' | string | null;
  browserLogMaintenanceError: string | null;
  logButtonActive: boolean;
  logOperationBusy?: boolean;
  recordingElapsedLabel: string;
  recordingDestinations: LogRecordingDestinationStatus[];
  recordingHasError: boolean;
  logButtonDisabled: boolean;
  logButtonTitle: string;
  toggleLogRecording: () => void;
  prepareBrowserLogExport: (scope?: string | string[], includeInfo?: BrowserLogExportPlan['includeInfo']) => void;
  deliverPreparedBrowserLogExport: () => void;
  prepareNextBrowserLogExport: () => void;
  discardPreparedBrowserLogExport: () => void;
  refreshBrowserLogs: () => void;
  deleteBrowserLogSession: (sessionId: string) => void;
  deleteAllBrowserLogs: () => void;
}
