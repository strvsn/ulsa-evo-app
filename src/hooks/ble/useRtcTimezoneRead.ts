import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { IBLEAdapter } from '../../services/ble';
import { getTimezoneById } from '../../services/timezoneCatalog';
import type { RtcTimeStatus } from '../../types/ble';
import { normalizeBleUserMessage } from '../../utils/normalizeBleUserMessage';

interface UseRtcTimezoneReadOptions {
  rtcRefreshInFlightRef: MutableRefObject<boolean>;
  rtcRequestSeqRef: MutableRefObject<number>;
  setRtcTimeStatus: Dispatch<SetStateAction<RtcTimeStatus>>;
}

export const useRtcTimezoneRead = ({
  rtcRefreshInFlightRef,
  rtcRequestSeqRef,
  setRtcTimeStatus,
}: UseRtcTimezoneReadOptions) => useCallback(async (
  adapter: IBLEAdapter,
  options: { force?: boolean; shouldApply?: () => boolean } = {}
): Promise<number | null> => {
  if (rtcRefreshInFlightRef.current && !options.force) {
    return null;
  }

  rtcRefreshInFlightRef.current = true;
  const requestSeq = ++rtcRequestSeqRef.current;
  const shouldApply = options.shouldApply ?? (() => true);
  const isLatestApplicableRequest = () =>
    shouldApply() && rtcRequestSeqRef.current === requestSeq;
  const readStartedAt = Date.now();
  try {
    const timezoneStatus = await adapter.getRtcTimezoneStatus();
    const readFinishedAt = Date.now();

    if (!isLatestApplicableRequest()) return null;

    if (!timezoneStatus) {
      setRtcTimeStatus((current) => ({
        ...current,
        supported: false,
        readError: 'RTC時刻・地域の情報を本体から取得できませんでした',
        lastReadAt: readFinishedAt,
      }));
      return null;
    }

    const zone = timezoneStatus.zoneConfigured
      ? getTimezoneById(timezoneStatus.zoneId)
      : null;
    const hasDeviceTime = timezoneStatus.rtcReadable && timezoneStatus.utcValid;
    const deviceTime = hasDeviceTime
      ? new Date(timezoneStatus.rtcUnixSeconds * 1000)
      : null;
    const systemTimeAtRead = new Date(Math.floor(Math.round((readStartedAt + readFinishedAt) / 2) / 1000) * 1000);
    const offsetMs = deviceTime
      ? deviceTime.getTime() - systemTimeAtRead.getTime()
      : null;
    const readError = !timezoneStatus.rtcDetected
      ? 'RTCを検出できません'
      : !timezoneStatus.rtcReadable
        ? 'RTCを読み取れません'
        : !timezoneStatus.utcValid
          ? 'RTC時刻は未確定です。時刻と地域を同期してください'
          : !timezoneStatus.zoneConfigured
            ? '本体の地域が未設定です'
            : !timezoneStatus.nvsPersisted
              ? '本体の地域設定が保存されていません'
              : !zone
                ? '本体の地域IDをこのアプリのTZDBで解決できません。地域を再設定してください'
                : null;

    setRtcTimeStatus((current) => ({
      ...current,
      deviceTime,
      deviceEpochSeconds: hasDeviceTime ? timezoneStatus.rtcUnixSeconds : null,
      systemTimeAtRead,
      offsetMs,
      offsetAssessment: 'single',
      lastReadAt: readFinishedAt,
      supported: true,
      readError,
      zoneId: timezoneStatus.zoneConfigured ? timezoneStatus.zoneId : null,
      zoneName: zone?.name ?? null,
      totalUtcOffsetMinutes: zone ? timezoneStatus.totalUtcOffsetMinutes : null,
      standardUtcOffsetMinutes: zone ? timezoneStatus.standardUtcOffsetMinutes : null,
      dstOffsetMinutes: zone ? timezoneStatus.dstOffsetMinutes : null,
      tzdbVersion: timezoneStatus.tzdbVersion,
      rtcDetected: timezoneStatus.rtcDetected,
      rtcReadable: timezoneStatus.rtcReadable,
      utcValid: timezoneStatus.utcValid,
      zoneConfigured: timezoneStatus.zoneConfigured,
      nvsPersisted: timezoneStatus.nvsPersisted,
      dstActive: timezoneStatus.dstActive,
      operationGeneration: timezoneStatus.operationGeneration,
      lastOperation: timezoneStatus.lastOperation,
      lastResult: timezoneStatus.result,
      operationBusy: timezoneStatus.busy,
      deviceError: timezoneStatus.error,
    }));

    return offsetMs;
  } catch (rtcErr) {
    if (!isLatestApplicableRequest()) return null;
    const readFinishedAt = Date.now();
    setRtcTimeStatus((current) => ({
      ...current,
      supported: false,
      readError: normalizeBleUserMessage(rtcErr instanceof Error ? rtcErr.message : '') || 'RTC時刻取得に失敗しました',
      lastReadAt: readFinishedAt,
    }));
    return null;
  } finally {
    if (rtcRequestSeqRef.current === requestSeq) {
      rtcRefreshInFlightRef.current = false;
    }
  }
}, [rtcRefreshInFlightRef, rtcRequestSeqRef, setRtcTimeStatus]);
