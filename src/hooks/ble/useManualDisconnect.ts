import { useCallback, type MutableRefObject } from 'react';
import type { IBLEAdapter } from '../../services/ble';
import { logBLEDebug } from '../../services/ble/bleLogger';
import type { BLEConnectionState } from './types';

export function useManualDisconnect(
  health: import('./linkHealth').LinkHealth,
  adapterRef: MutableRefObject<IBLEAdapter | null>, established: MutableRefObject<boolean>,
  connectionSessionRef: MutableRefObject<number>, cancel: () => void,
  handleDisconnect: (state?: BLEConnectionState) => void, setError: (message: string | null) => void,
) {
  return useCallback(async () => {
    cancel();
    if (established.current) health.disconnected(false);
    established.current = false;
    const adapter = adapterRef.current;
    if (!adapter) return;

    const session = connectionSessionRef.current;
    logBLEDebug('BLE disconnect requested', { session, at: Date.now() });
    try {
      await adapter.disconnect();
      // The callback may already have closed this session and the user may have reconnected.
      if (session !== connectionSessionRef.current) return;
      handleDisconnect();
      setError(null);
    } catch (err) {
      if (session !== connectionSessionRef.current) return;
      console.error('切断エラー:', err);
      handleDisconnect('uncertain');
      setError('BLE接続状態は不明です。切断を再試行してください');
    }
  }, [adapterRef, cancel, health, established, connectionSessionRef, handleDisconnect, setError]);
}
