import type { CardLogControlOp, CardLogControlResult, CardLogControlStatus, CardLogDetailStatus } from '../../types/ble';

export const CARD_LOG_CONTROL_STATUS_LENGTH = 6;

export const CARD_LOG_OP_CODES: Record<CardLogControlOp, number> = {
  read: 0x00,
  start: 0x01,
  stop: 0x02,
};

const OP_BY_CODE = new Map<number, CardLogControlOp>(
  Object.entries(CARD_LOG_OP_CODES).map(([op, code]) => [code, op as CardLogControlOp])
);

const RESULT_BY_CODE = new Map<number, CardLogControlResult>([
  [0x00, 'ok'],
  [0x01, 'queued'],
  [0x02, 'busy'],
  [0x03, 'invalidLength'],
  [0x04, 'invalidOp'],
  [0x05, 'unavailable'],
  [0x06, 'failed'],
  [0x07, 'wrongMode'],
]);

export const buildCardLogControlRequest = (op: CardLogControlOp): Uint8Array => {
  const opCode = CARD_LOG_OP_CODES[op];
  if (opCode === undefined) {
    throw new Error(`未対応のカードログ操作です: ${op}`);
  }
  return new Uint8Array([opCode]);
};

// A control read may replace STOP/BUSY (or a rejected START) with READ/OK.
// Check the existing post-command reads before resolving the user's operation.
export const cardLogOperationFailure = (
  enabled: boolean,
  response: CardLogControlStatus | null,
  control: CardLogControlStatus | null,
  detail: CardLogDetailStatus | null,
): string | null => {
  const op = enabled ? 'start' : 'stop';
  const retry = '設定の「カードを更新」で再確認してください。';
  const unconfirmed = `前回の操作でカードログの${enabled ? '開始' : '停止'}を確認できませんでした。${retry}`;
  for (const status of [response, control]) {
    if (!status || status.protocolVersion !== 1 || (status.lastOp !== op && status.lastOp !== 'read')) {
      return unconfirmed;
    }
    if (enabled && status.result === 'wrongMode') {
      return 'カードログを開始するには本体をI2C計測モードに戻してください。';
    }
    if (status.result === 'busy' || status.result === 'queued') return unconfirmed;
    if (status.result !== 'ok') return `カードログ操作が完了しませんでした: ${status.result}`;
    if (status.loggingEnabled !== enabled || !status.cardAvailable) return unconfirmed;
    // STOP is idempotent even after a storage fault. Before the legacy fallback,
    // require Ready (3) and either no stop reason (0) or User Disabled (5).
    if (!enabled && (status.cardState !== 3 || ![0, 5].includes(status.stopReasonCode))) return unconfirmed;
  }

  // Older firmware can acknowledge the command directly without Detail.
  if (!detail) return response?.lastOp === op ? null : unconfirmed;
  if (detail.loggingEnabled !== enabled || detail.inputPaused || detail.recovering) return unconfirmed;
  if (detail.protocolVersion === 2) {
    if (detail.recordingRequested !== enabled || detail.quiescent !== (op === 'stop')) return unconfirmed;
  } else if (detail.protocolVersion !== 1) return unconfirmed;
  if (enabled) return detail.cardAvailable && !detail.errorStop ? null : unconfirmed;
  if (detail.fileOpen || detail.bufferedBytes !== 0) return unconfirmed;

  const saveUnconfirmed = `前回のカードログ停止時に全行の保存を確認できませんでした。${retry}`;
  if (!detail.cardAvailable || detail.errorStop) return saveUnconfirmed;
  if (detail.protocolVersion === 1) return response?.lastOp === op ? null : saveUnconfirmed;
  if (detail.queueDepth !== 0 || detail.syncedLogCount !== detail.logCount ||
      detail.droppedLogCount !== 0 || detail.uncertainLogCount !== 0) return saveUnconfirmed;
  return null;
};

export const parseCardLogControlStatus = (value: DataView): CardLogControlStatus => {
  if (value.byteLength < CARD_LOG_CONTROL_STATUS_LENGTH) {
    throw new Error(`カードログ制御ステータスが短すぎます: ${value.byteLength} bytes`);
  }

  const lastOpCode = value.getUint8(1);
  const resultCode = value.getUint8(2);
  const flags = value.getUint8(4);

  return {
    protocolVersion: value.getUint8(0),
    lastOpCode,
    lastOp: OP_BY_CODE.get(lastOpCode) ?? 'unknown',
    resultCode,
    result: RESULT_BY_CODE.get(resultCode) ?? 'unknown',
    cardState: value.getUint8(3),
    flags,
    cardAvailable: (flags & 0x01) !== 0,
    loggingEnabled: (flags & 0x02) !== 0,
    canLog: (flags & 0x04) !== 0,
    stopReasonCode: value.getUint8(5),
  };
};
