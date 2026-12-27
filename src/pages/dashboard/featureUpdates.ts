import type { UseBLEReturn } from '../../hooks/useBLE';
import type { useUsb } from '../../hooks/useUsb';
import { getShippingReportFirmwareRequirement } from '../../services/updateNotices';

export type ConnectedUnit = Pick<UseBLEReturn,
  'connectionState' | 'connectionSession' | 'dataState' | 'deviceInfo' | 'capabilitiesStatus' |
  'stm32FirmwareVersion' | 'rtcTimeStatus' | 'cardLogSettingsStatus' | 'i2cConfigStatus'>;
export type WiredUnit = Pick<ReturnType<typeof useUsb>,
  'supported' | 'active' | 'connected' | 'deviceId' | 'updateRequired' | 'noMeasurement'>;

type Chip = 'STM32' | 'ESP32' | 'ESP32・STM32';
export interface LimitedFeature {
  title: string;
  chip: Chip;
  detail?: string;
}

// Interface 0x0e shipped on these four Demo releases. Later builds can share
// a revision with a different interface. Never infer support from r alone.
function isEarlierDemo(ble: ConnectedUnit): boolean {
  const info = ble.deviceInfo;
  if (ble.capabilitiesStatus?.interfaceRevision !== 0x0e || info?.modelNumber !== 'ULSA EVO') return false;
  const match = /^r(9|10|11|12)\.g[0-9a-f]{7,40}\.demo$/.exec(info.softwareRevision);
  return !!match && info.firmwareRevision === '1.0.' + (Number(match[1]) - 9);
}

export function limitedFeatures(ble: ConnectedUnit, usb: WiredUnit, nfcAvailable: boolean): LimitedFeature[] {
  if (usb.active) return [];
  if (ble.connectionState !== 'connected' || !['live', 'stale'].includes(ble.dataState) ||
      (ble.deviceInfo?.modelNumber && ble.deviceInfo.modelNumber !== 'ULSA EVO')) return [];

  const features: LimitedFeature[] = [];
  const caps = ble.capabilitiesStatus;
  const confirmed = caps?.protocolVersion === 1 && caps.interfaceRevision > 0 ? caps : null;
  const report = getShippingReportFirmwareRequirement(confirmed, ble.stm32FirmwareVersion);
  if (report.needsEsp32 || report.needsStm32) {
    features.push({
      title: '出荷成績書の読み取り',
      chip: report.needsEsp32 && report.needsStm32 ? 'ESP32・STM32' : report.needsEsp32 ? 'ESP32' : 'STM32',
      ...(report.needsEsp32ForStm32Update && { detail: 'アプリから更新する場合は、先にESP32を更新してください。' }),
    });
  }
  if (!confirmed) return features;
  const add = (title: string) => features.push({ title, chip: 'ESP32' });
  if (isEarlierDemo(ble)) {
    if (usb.supported) add('USBでの計測・記録');
    if (nfcAvailable && !ble.deviceInfo?.productSerial) add('NFCタグによる本体の指定');
  }
  // SD presence, a missing clock and an unread serial do not imply old firmware.
  if (confirmed.cardLogControl && confirmed.cardLogSettings === false && !ble.cardLogSettingsStatus) {
    add('SDカードの記録間隔の設定');
  }
  if (confirmed.interfaceRevision < 0x0e && confirmed.timezoneConfig === false &&
      ble.rtcTimeStatus?.supported !== true) add('タイムゾーンの設定');
  if (confirmed.i2cConfigControl === false && !ble.i2cConfigStatus) add('本体の計測設定');
  if (confirmed.ledWindReactive === false) add('風速に応じたLED表示');
  if (confirmed.stm32UpdateControl === false && !report.needsEsp32ForStm32Update) {
    add('アプリからのSTM32更新');
  }
  return features;
}

type BusyState = Pick<UseBLEReturn,
  'connectionState' | 'otaControlBusy' | 'stm32UpdateControlBusy' | 'otaControlStatus' |
  'stm32UpdateControlStatus' | 'cardLogControlBusy' | 'deviceResetBusy' | 'i2cConfigBusy' |
  'deviceResetStatus' | 'firmwareInfoBusy'>;

export function unitBusy(ble: BusyState, usb: WiredUnit): boolean {
  const reset = ble.deviceResetStatus;
  return Boolean((usb.active && !usb.connected) ||
    !['disconnected', 'connected'].includes(ble.connectionState) || ble.otaControlBusy ||
    ble.stm32UpdateControlBusy || ble.otaControlStatus?.portalActive || ble.otaControlStatus?.updating ||
    ble.stm32UpdateControlStatus?.portalActive || ble.stm32UpdateControlStatus?.updating ||
    ble.cardLogControlBusy || ble.firmwareInfoBusy || ble.i2cConfigBusy || ble.deviceResetBusy ||
    reset?.esp32ResetPending || reset?.esp32Rebooting || reset?.stm32ResetPending || reset?.stm32Resetting);
}
