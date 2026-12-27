import { describe, expect, it, vi } from 'vitest';
import { crc16, decodeLine, UsbReader, type TimedMeasurement } from './measurement';

const first = '$EVO,1,123,65535,4294967250,10,1,0,190.00,2.25,-2.20,-12.34,341.20,192,6,0,0,S,ABCDE001,255*AA06';
const identity = '$EVOID,1,ULSA-EVO,-,demo,1.2.0,13,00000000,0,123,0,-1,10,ABCDE001*860E';
const second = '$EVO,1,123,0,54,10,1,0,190.00,2.25,-2.20,-12.34,341.20,192,6,0,0,S,ABCDE001,255*B830';
const previous = 'Node:123 Valid:1 Dir:173deg Speed: 0.02m/s A: +0.00m/s B: -0.02m/s Head: -0.02m/s Temp: 24.3degC Sound:345.90m/s';
const wrap = (body: string) => '$' + body + '*' + crc16(body);
function message(values: Record<number, string | number> = {}, template = first) {
  const parts = template.slice(1, -5).split(',');
  if (values[17] === 'F') {
    parts[7] = parts[14] = parts[15] = '255';
    parts[19] = '0';
  }
  Object.entries(values).forEach(([key, value]) => { parts[Number(key)] = String(value); });
  return wrap(parts.join(','));
}
function reader() {
  const samples: TimedMeasurement[] = [];
  const identify = vi.fn();
  const wire = new UsbReader(v => samples.push(v), identify);
  return { wire, samples, identify };
}

describe('USB measurement v1', () => {
  it('matches the firmware fixtures including sequence and clock rollover', () => {
    expect(crc16('123456789')).toBe('29B1');
    const { wire, samples, identify } = reader();
    const stream = 'boot\r\n' + first + '\r\n' + identity + '\n' + second + '\n';
    for (const c of stream) wire.push(c, 1000);
    expect(samples.map(s => s.data.timestamp)).toEqual([1000, 1100]);
    expect(samples[0].data).toMatchObject({ nodeId: 123, windDirection: 190, windSpeed: 2.25,
      headingSpeed: -2.2, soundSpeed: 341.2, temperature: -12.34, sensorStatus: 1 });
    expect(identify).toHaveBeenCalledWith(expect.objectContaining({
      profile: 'demo', node: 123, hz: 10, stmRevision: 0, utcValid: -1, serial: undefined,
    }));
    expect(wire.stats).toEqual({ damaged: 0, outOfOrder: 0, missing: 0, invalid: 0, accepted: 2, restarts: 0 });
  });
  it.each([1, 2, 5, 10, 25, 50])('uses original FIFO ticks and stride at %d Hz without clock or host pacing', hz => {
    const { wire, samples } = reader();
    const seq = 65535, ms = 4294967290;
    const data = [0, 1, 3].map((i, idx) => message({
      3: (seq + i * 50 / hz) & 0xffff, 4: (ms + i * 1000 / hz + (idx === 1 ? 1 : 0)) >>> 0,
      5: hz, 17: 'F', 16: idx === 2 ? 1 : 0, 15: 255,
    }));
    wire.push(data.join('\n') + '\n', 100_000);
    expect(samples.map(s => s.data.timestamp)).toEqual([100_000, 100_001 + 1000 / hz, 100_000 + 3000 / hz]);
    expect(samples.map(s => s.receivedAt)).toEqual([100_000, 100_000, 100_000]);
    expect(wire.stats.missing).toBe(1);
    expect(samples[2].dropped).toBe(1);
  });
  it('does not invent a rate when capture time is the only available source', () => {
    const { wire, samples } = reader();
    wire.push(message({ 5: 0, 17: 'I' }) + '\n' + message({ 3: 0, 4: 21, 5: 0, 17: 'I' }) + '\n', 2000);
    expect(samples.map(s => s.data.timestamp)).toEqual([2000, 2067]);
  });
  it('rejects duplicates, reverse time, off-grid sequences and retired epochs', () => {
    const { wire, samples } = reader();
    const f = message({ 17: 'F' });
    const b = message({ 18: '00000002', 4: 0, 3: 1 });
    wire.push([f, f, message({ 17: 'F' }, second),
      message({ 17: 'F', 3: 4, 4: 4294967249 }), b, second, previous].join('\n') + '\n', 1111);
    expect(wire.stats).toMatchObject({ outOfOrder: 5, missing: 0, restarts: 1 });
    expect(samples.map(s => s.data.timestamp)).toEqual([1111, 1112]);
  });
  it('never joins identity from another node, stream or rate', () => {
    const { wire, identify } = reader();
    wire.push([identity, first, message({ 9: 0 }, identity), message({ 12: 50 }, identity),
      message({ 13: '01010101' }, identity), message({ 3: '123456ABCDEF', 4: 'initial', 10: 64, 11: 0 }, identity)].join('\n') + '\n');
    expect(identify).toHaveBeenCalledTimes(1);
    expect(identify.mock.calls[0][0]).toMatchObject({ serial: '123456ABCDEF', profile: 'initial', average: 64 });
  });
  it('resynchronizes after a split or overlong line without accepting corrupted data', () => {
    const { wire, samples } = reader();
    wire.push('noise' + first.slice(0, 50) + first + '\n$EVO' + '0'.repeat(500_000) +
      '\n' + second.replace('2.25', '8.25') + '\n' + second + '\n');
    expect(samples).toHaveLength(2);
    expect(wire.stats.damaged).toBe(3);
  });
  it('keeps invalid data distinct from a calm measurement and accepts a cold advisory', () => {
    const { wire, samples } = reader();
    wire.push(message({ 6: 0, 7: 5, 12: '0.00', 13: 128 }) + '\n' + message({ 7: 2 }, second) + '\n');
    expect(samples.map(s => s.data.sensorStatus)).toEqual([0, 1]);
    expect(wire.stats.invalid).toBe(1);
    expect(decodeLine(message({ 7: 4 }))).toMatchObject({ data: { sensorStatus: 0 } });
  });
  it('preserves the FIFO quality bits without mistaking them for service or cause', () => {
    for (const quality of [0, 1, 2, 4, 8, 15]) {
      const frame = decodeLine(message({ 17: 'F', 19: quality }));
      expect(frame).toMatchObject({ quality, data: { sensorStatus: quality ? 0 : 1 } });
      if (frame?.kind !== 'sample') throw new Error('sample');
      expect(frame.data.activeCause).toBeUndefined();
      expect(frame.data.serviceStatus).toBeUndefined();
      expect(frame.data.ntcReadingStatus).toBeUndefined();
    }
    for (const [index, value] of [[7, 0], [14, 3], [15, 1], [19, 16]]) {
      expect(decodeLine(message({ 17: 'F', [index]: value }))).toBeNull();
    }
    expect(decodeLine(message({ 5: 0, 17: 'U' }))).toMatchObject({ source: 'U', hz: 0 });
    expect(decodeLine(message({ 17: 'U' }))).toBeNull();
  });
  it('validates fields, flags and identity even when the checksum is correct', () => {
    for (const [index, value] of [[0, 'EV'], [1, '2'], [2, '256'], [3, '-1'], [3, '65536'],
      [4, '4294967296'], [5, '0'], [5, '20'], [6, '0'], [7, '13'], [8, '360.00'],
      [9, 'NaN'], [9, '1e1'], [9, '100.01'], [10, '-100.01'], [11, '200.00'], [12, '1.23'],
      [13, '191'], [14, ''], [15, '77'], [16, '1.0'], [17, 'B'], [18, 'FF']] as const) {
      expect(decodeLine(message({ [index]: value }))).toBeNull();
    }
    for (const [index, value] of [[2, 'other'], [3, 'bad'], [4, 'private'], [5, '1'], [8, '-1'],
      [10, '3'], [11, '2'], [12, '15']] as const) expect(decodeLine(message({ [index]: value }, identity))).toBeNull();
    expect(decodeLine(wrap(first.slice(1, -5) + ',trailing'))).toBeNull();
  });
  it('detects an earlier format only for prompting and never publishes its values', () => {
    for (const old of [previous, previous.replace(/ A:.* Head:/, ' Head:')]) {
      expect(decodeLine(old)).toEqual({ kind: 'unsupported' });
      const sample = vi.fn(), update = vi.fn();
      const wire = new UsbReader(sample, vi.fn(), update);
      wire.push(old.slice(0, 64) + 'SD50_Q 1\n' + old.slice(64) + '\n');
      wire.push(old.replace('Node:123', 'Node:999') + '\n' + old.slice(0, 10));
      expect(update).not.toHaveBeenCalled();
      wire.push(old.slice(10) + '\r\n' + first + '\n');
      wire.push(old + '\n');
      expect(update).toHaveBeenCalledOnce();
      expect(sample).not.toHaveBeenCalled();
      expect(wire.stats).toMatchObject({ accepted: 0, damaged: 2 });
    }
  });

  it('never lets a stray earlier line interrupt a confirmed stream', () => {
    const sample = vi.fn(), update = vi.fn();
    const wire = new UsbReader(sample, vi.fn(), update);
    wire.push([first, previous, second, ''].join('\n'));
    expect(sample).toHaveBeenCalledTimes(2);
    expect(update).not.toHaveBeenCalled();
    expect(wire.stats.outOfOrder).toBe(1);
  });
});

describe('opening a live USB port', () => {
  function opening() {
    const samples: TimedMeasurement[] = [];
    const identify = vi.fn(), update = vi.fn();
    return { samples, identify, update,
      wire: new UsbReader(v => samples.push(v), identify, update, 'live') };
  }
  const row = (seq: number, changes: Record<number, string | number> = {}) =>
    message({ 3: seq & 65535, 4: (seq * 100) >>> 0, ...changes }) + '\n';

  it.each([2311, 32782, 65551])('waits for the current stream after a queued tail ending at sequence 14 (next %i)', start => {
    const { wire, samples, identify, update } = opening();
    wire.push(row(12) + identity + '\n', 5100, 0);
    wire.push(row(13), 5210, 110);
    wire.push(row(14) + previous + '\n', 5340, 240);
    const current = (n: number) => row(n, { 16: start - 15 });
    wire.push(current(start), 5350, 250);
    wire.push(current(start + 1) + current(start + 2), 5550, 450);
    expect(samples).toEqual([]);
    wire.push(current(start + 3), 5650, 550);
    expect(samples.map(f => f.seq)).toEqual([0, 1, 2, 3].map(n => (start + n) & 65535));
    expect(samples.map(f => f.data.timestamp)).toEqual([5350, 5450, 5550, 5650]);
    expect(samples.map(f => f.receivedAt)).toEqual([5350, 5550, 5550, 5650]);
    expect(wire.stats).toMatchObject({ accepted: 4, missing: 0, restarts: 0, outOfOrder: 1 });
    expect(identify).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    wire.push(row(start + 6, { 16: start - 13 }), 5950, 850);
    expect(samples.at(-1)).toMatchObject({ missing: 2, dropped: start - 13, data: { timestamp: 5950 } });
    expect(wire.stats.missing).toBe(2);
  });

  it('does not decide in the middle of the last buffered read and never joins a stale identity', () => {
    const { wire, samples, identify } = opening();
    wire.push(row(3) + identity + '\n', 100, 0);
    wire.push(row(4) + row(5) + row(65542), 400, 300);
    expect(samples).toHaveLength(0);
    wire.push(row(65543) + row(65544) + row(65545), 700, 600);
    expect(samples.map(f => f.seq)).toEqual([6, 7, 8, 9]);
    expect(identify).not.toHaveBeenCalled();
  });

  it('anchors from the latest value of a batch, even across tick and sequence rollover', () => {
    const { wire, samples, identify } = opening();
    const lines = first + '\n' + identity + '\n' + second + '\n';
    wire.push(lines.slice(0, 43), 997, 7);
    wire.push(lines.slice(43), 1000, 10);
    expect(identify).not.toHaveBeenCalled();
    wire.push(row(1, { 4: 154 }) + row(2, { 4: 254 }) + row(3, { 4: 354 }), 1250, 260);
    expect(samples.map(f => f.data.timestamp)).toEqual([850, 950, 1050, 1150, 1250]);
    expect(samples.every(f => f.data.timestamp <= f.receivedAt)).toBe(true);
    expect(identify).toHaveBeenCalledOnce();
    expect(wire.stats).toMatchObject({ accepted: 5, missing: 0, restarts: 0 });
  });

  it.each([1, 2, 5, 10, 25, 50])('synchronizes FIFO at %i Hz with clock jitter and no RTC', hz => {
    const { wire, samples } = opening();
    for (let n = 0; n <= hz; ++n) {
      const ms = 1000 * n / hz;
      wire.push(row(65535 + 50 * n / hz, { 4: (ms + n % 2 - 10) >>> 0, 5: hz, 17: 'F' }), 1000 + ms, ms);
    }
    expect(samples).toHaveLength(hz + 1);
    expect(wire.stats).toMatchObject({ missing: 0, outOfOrder: 0 });
    expect(samples.at(-1)!.data.timestamp - samples[0].data.timestamp).toBe(1000 + hz % 2);
  });

  it('replaces the provisional stream on identity change and preserves subsequent restart detection', () => {
    const { wire, samples, identify } = opening();
    wire.push(row(4) + identity + '\n', 1000, 0);
    const next = (n: number) => row(n, { 2: 33, 5: 0, 17: 'U', 18: 'ABCDEF22' });
    wire.push(next(5) + identity + '\n', 1300, 300);
    expect(samples).toHaveLength(0);
    wire.push(next(6), 1600, 600);
    expect(identify).not.toHaveBeenCalled();
    expect(samples.map(f => f.node)).toEqual([33, 33]);
    wire.push(row(10) + next(7), 1800, 800);
    expect(wire.stats).toMatchObject({ restarts: 1, outOfOrder: 1, accepted: 3 });
  });
});
