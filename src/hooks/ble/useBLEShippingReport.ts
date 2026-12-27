import { normalizeBleUserMessage } from '../../utils/normalizeBleUserMessage';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { IBLEAdapter } from '../../services/ble';
import type { ShippingReportViewState } from '../../types/shippingReport';
import type { BLEConnectionState } from './types';
import type { DeviceModeStatus } from '../../types/ble';
import { ShippingReportError } from '../../services/ble/shippingReportProtocol';

type Options = {
  adapterRef: MutableRefObject<IBLEAdapter | null>;
  connectionSessionRef: MutableRefObject<number>;
  connectionState: BLEConnectionState;
  deviceModeStatus?: DeviceModeStatus | null;
};

/** useBLE owns this session cache; changing drawer tabs never reads the report again. */
export const useBLEShippingReport = ({ adapterRef, connectionSessionRef, connectionState, deviceModeStatus }: Options) => {
  const [state, setState] = useState<ShippingReportViewState>({ status: 'disconnected', report: null, message: null });
  const cacheRef = useRef<{ session: number; state: ShippingReportViewState } | null>(null);
  const pendingRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const revisionRef = useRef(0);
  const session = connectionSessionRef.current;
  const mode = deviceModeStatus?.mode;
  const maintenance = !!mode && ['command', 'uartBridge', 'wifiPortal', 'bootloader', 'stm32Update'].includes(mode);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    revisionRef.current++;
    pendingRef.current = null;
    cacheRef.current = null;
    setState({ status: connectionState === 'connected' ? 'idle' : 'disconnected', report: null, message: null });
  }, [connectionState, session]);

  const invalidateShippingReport = useCallback(() => {
    if (connectionState !== 'connected' || (!cacheRef.current?.state.report && pendingRef.current === null)) return;
    revisionRef.current++;
    pendingRef.current = null;
    const stale: ShippingReportViewState = { status: 'stale', report: null, message: null };
    cacheRef.current = { session: connectionSessionRef.current, state: stale };
    setState(stale);
  }, [connectionState, connectionSessionRef]);

  useEffect(() => {
    if (maintenance) invalidateShippingReport();
  }, [maintenance, invalidateShippingReport]);

  const loadShippingReport = useCallback(async () => {
    const adapter = adapterRef.current;
    const requestedSession = connectionSessionRef.current;
    if (maintenance || !adapter || connectionState !== 'connected' || pendingRef.current === requestedSession) return;
    if (cacheRef.current?.session === requestedSession && ['ready', 'stale'].includes(cacheRef.current.state.status)) { setState(cacheRef.current.state); return; }
    const revision = revisionRef.current;
    const isCurrent = () => mountedRef.current && adapterRef.current === adapter
      && connectionSessionRef.current === requestedSession && revisionRef.current === revision && adapter.getConnectionState() === 'connected';
    pendingRef.current = requestedSession;
    setState({ status: 'loading', report: null, message: null });
    try {
      const report = await adapter.getShippingReport(isCurrent);
      if (!isCurrent()) return;
      const next: ShippingReportViewState = report
        ? { status: report.recordStatus === 2 ? 'inconsistent' : report.recordStatus === 1 ? 'incomplete' : 'ready', report, message: null }
        : { status: 'unsupported', report: null, message: null };
      if (report) cacheRef.current = { session: requestedSession, state: next };
      setState(next);
    } catch (error) {
      if (!isCurrent()) return;
      setState({ status: error instanceof ShippingReportError ? error.kind : 'communication', report: null,
        message: error instanceof Error ? normalizeBleUserMessage(error.message) : null });
    } finally {
      if (pendingRef.current === requestedSession) pendingRef.current = null;
    }
  }, [adapterRef, connectionSessionRef, connectionState, maintenance]);

  const shippingReportState: ShippingReportViewState = maintenance && connectionState === 'connected' && state.status !== 'stale'
    ? { status: 'maintenance', report: null, message: null } : state;
  return { shippingReportState, loadShippingReport, invalidateShippingReport };
};

/** Wrap only user-invoked state-changing controls, preserving existing payload/order/results. */
export const useShippingReportActions = ({ invalidateShippingReport, resetDevice, writeOtaControl, writeStm32UpdateControl }: Pick<IBLEAdapter, 'resetDevice' | 'writeOtaControl' | 'writeStm32UpdateControl'> & { invalidateShippingReport: () => void }) => {
  const reset = useCallback<IBLEAdapter['resetDevice']>((target) => {
    if (target === 'stm32') invalidateShippingReport();
    return resetDevice(target);
  }, [invalidateShippingReport, resetDevice]);
  const ota = useCallback<IBLEAdapter['writeOtaControl']>((op) => {
    if (op !== 'read') invalidateShippingReport();
    return writeOtaControl(op);
  }, [invalidateShippingReport, writeOtaControl]);
  const stm32 = useCallback<IBLEAdapter['writeStm32UpdateControl']>((op, binding) => {
    if (op !== 'read') invalidateShippingReport();
    return writeStm32UpdateControl(op, binding);
  }, [invalidateShippingReport, writeStm32UpdateControl]);
  return { resetDevice: reset, writeOtaControl: ota, writeStm32UpdateControl: stm32 };
};
