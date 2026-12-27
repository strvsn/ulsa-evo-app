import { describe, expect, it } from 'vitest';
import { buildCardLogControlRequest, cardLogOperationFailure, parseCardLogControlStatus } from './cardLogControl';
import { parseCardLogDetailStatus } from './bleDataParser';

const viewFromBytes = (...bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);

describe('SD operation readback', () => {
  const stopped = parseCardLogControlStatus(viewFromBytes(1, 0, 0, 3, 1, 5));
  const running = parseCardLogControlStatus(viewFromBytes(1, 0, 0, 4, 7, 0));
  const acknowledged = parseCardLogControlStatus(viewFromBytes(1, 2, 0, 3, 1, 5));
  const bytes = new DataView(new ArrayBuffer(36));
  bytes.setUint8(0, 2);
  bytes.setUint8(1, 1);
  bytes.setUint8(2, 3);
  bytes.setUint8(3, 5);
  bytes.setUint8(5, 8);
  bytes.setUint32(6, 600, true);
  bytes.setUint32(20, 600, true);
  const synced = parseCardLogDetailStatus(bytes);

  it('accepts a confirmed stop with matching worker state and all rows synced', () => {
    expect(cardLogOperationFailure(false, stopped, stopped, synced)).toBeNull();
    expect(cardLogOperationFailure(false, acknowledged, stopped, synced)).toBeNull();
  });

  it.each([
    ['no card', 1, 0, 1],
    ['write failure', 2, 0, 3],
    ['file failure', 2, 0, 4],
    ['no space on write', 2, 0, 6],
    ['capacity reserve with mounted card', 3, 1, 6],
    ['recovery exhausted', 1, 0, 7],
    ['writer still logging', 4, 1, 0],
  ] as const)('preserves a control fault on STOP/OK without Detail: %s', (_, state, flags, reason) => {
    const ack = parseCardLogControlStatus(viewFromBytes(1, 2, 0, state, flags, reason));
    const read = parseCardLogControlStatus(viewFromBytes(1, 0, 0, state, flags, reason));
    expect(cardLogOperationFailure(false, ack, read, null)).toContain('カードを更新');
    expect(cardLogOperationFailure(false, acknowledged, read, null)).toContain('カードを更新');
    expect(cardLogOperationFailure(false, ack, stopped, null)).toContain('カードを更新');
  });

  it('still accepts a healthy legacy STOP and a slow write advisory after complete sync', () => {
    const legacy = parseCardLogControlStatus(viewFromBytes(1, 2, 0, 3, 1, 0));
    expect(cardLogOperationFailure(false, legacy, stopped, null)).toBeNull();
    expect(cardLogOperationFailure(false, stopped, stopped, { ...synced, slowWrite: true })).toBeNull();
  });

  it('requires an explicit acknowledgement without Detail, never inferring counters from a prefix', () => {
    expect(cardLogOperationFailure(false, acknowledged, stopped, null)).toBeNull();
    expect(cardLogOperationFailure(false, stopped, stopped, null)).toContain('停止');
    const prefix = parseCardLogDetailStatus(new DataView(bytes.buffer, 0, 20));
    expect(cardLogOperationFailure(false, stopped, stopped, prefix)).toContain('保存');
    const legacy = parseCardLogDetailStatus(viewFromBytes(1, 1, 3, 5, ...Array(16).fill(0)));
    expect(cardLogOperationFailure(false, acknowledged, stopped, legacy)).toBeNull();
    expect(cardLogOperationFailure(false, stopped, stopped, legacy)).toContain('保存');
  });

  it.each([
    { recordingRequested: true }, { recovering: true }, { quiescent: false }, { loggingEnabled: true },
    { fileOpen: true }, { bufferedBytes: 1 }, { queueDepth: 1 }, { syncedLogCount: 599 },
    { droppedLogCount: 1 }, { uncertainLogCount: 1 }, { cardAvailable: false },
    { errorStop: true, stopReasonCode: 6 }, { protocolVersion: 3 },
  ])('does not confirm a clean stop with %j', change => {
    expect(cardLogOperationFailure(false, acknowledged, stopped, { ...synced, ...change })).toContain('カードを更新');
  });

  it('rejects stale opcodes, missing readback, active logging and unresolved commands', () => {
    const start = parseCardLogControlStatus(viewFromBytes(1, 1, 0, 3, 1, 0));
    expect(cardLogOperationFailure(false, start, stopped, synced)).toContain('停止');
    for (const control of [start, null, running, { ...stopped, result: 'queued' as const }]) {
      expect(cardLogOperationFailure(false, acknowledged, control, synced)).toContain('停止');
    }
    expect(cardLogOperationFailure(false, { ...acknowledged, result: 'busy' }, stopped, synced)).toContain('停止');
  });

  it('requires active recording when a START acknowledgement is replaced by READ/OK', () => {
    const active = { ...synced, loggingEnabled: true, recordingRequested: true, quiescent: false };
    expect(cardLogOperationFailure(true, running, running, active)).toBeNull();
    expect(cardLogOperationFailure(true, running, running, null)).toContain('開始');
    expect(cardLogOperationFailure(true, running, stopped, active)).toContain('開始');
    expect(cardLogOperationFailure(true, running, running, synced)).toContain('開始');
    expect(cardLogOperationFailure(true, running, running, { ...active, inputPaused: true })).toContain('開始');
  });
});

describe('cardLogControl', () => {
  it('builds カードログ control requests', () => {
    expect(Array.from(buildCardLogControlRequest('read'))).toEqual([0x00]);
    expect(Array.from(buildCardLogControlRequest('start'))).toEqual([0x01]);
    expect(Array.from(buildCardLogControlRequest('stop'))).toEqual([0x02]);
  });

  it('parses カードログ control status', () => {
    expect(parseCardLogControlStatus(viewFromBytes(1, 0x01, 0, 3, 0x07, 0))).toEqual({
      protocolVersion: 1,
      lastOpCode: 0x01,
      lastOp: 'start',
      resultCode: 0,
      result: 'ok',
      cardState: 3,
      flags: 0x07,
      cardAvailable: true,
      loggingEnabled: true,
      canLog: true,
      stopReasonCode: 0,
    });
  });

  it('rejects truncated カードログ control status', () => {
    expect(() => parseCardLogControlStatus(viewFromBytes(1, 0x01, 0, 3, 0x07))).toThrow('短すぎます');
  });

  it('decodes a start rejected outside I2C measurement without changing the status length', () => {
    const status = parseCardLogControlStatus(viewFromBytes(1, 0x01, 0x07, 3, 0x01, 0));
    expect(status.result).toBe('wrongMode');
    expect(status.loggingEnabled).toBe(false);
  });
});
