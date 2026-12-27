import { describe, expect, it } from 'vitest';
import fixture from '../../../contracts/shipping-report-v1.fixture.json';
import { parseShippingReport, parseShippingReportControl, shippingReportCrc32 } from './shippingReportProtocol';
import { assessShippingReportPoint, hasShippingReportPublicSpecification, shippingInspectionDetails, shippingReportTolerance } from './shippingReportDisplay';

const view = () => new DataView(Uint8Array.from(fixture.bytes).buffer);
const withCrc = (data: DataView) => { data.setUint32(12, shippingReportCrc32(data), true); return data; };

describe('shipping report v1', () => {
  it.each([[5, '0.30'], [6, '0.30'], [11.94, '0.60'], [20, '1.00'], [25, '1.25']] as const)(
    'checks the saved initial tolerance at %s m/s', (speed, expected) => {
      const data = view();
      data.setFloat32(72, speed, true);
      data.setFloat32(76, speed, true);
      data.setFloat32(80, shippingReportTolerance(data.getFloat32(72, true)), true);
      expect(parseShippingReport(withCrc(data)).initialTests[0].tolerance?.toFixed(2)).toBe(expected);
      data.setFloat32(80, .25, true);
      expect(() => parseShippingReport(withCrc(data))).toThrow(/許容値/);
    });

  it('parses the identical three-repository fixture without inventing an identity or live values', () => {
    const report = parseShippingReport(view());
    expect(report.crc32.toString(16).padStart(8, '0')).toBe(fixture.crc32);
    expect(report.serialNumber).toBe('010203-040506');
    expect(report.cpuId).toBe('0102030405060708090A0B0C');
    expect(report.registeredAt).toContain('2026/10/18 12:00');
    expect(report.points).toHaveLength(9);
    expect(report.initialTests).toHaveLength(3);
    expect(report.recordStatus).toBe(0);
    expect(hasShippingReportPublicSpecification(report)).toBe(true);
  });
  it.each([[0x7e010004, '1.0.4'], [0x7e010a0f, '1.10.15'], [123, '123']] as const)(
    'formats STM32 version code %i and preserves unmarked values', (code, label) => {
      const data = view();
      data.setUint32(44, code, true);
      data.setUint32(48, 16, true);
      expect(parseShippingReport(withCrc(data)).firmware).toBe(`${label} / r16`);
    },
  );
  it.each([0, 5, 6, 10, 25])('uses reference %s, inclusive boundary and raw values', (reference) => {
    const point = { ...parseShippingReport(view()).points[1], reference, measured: reference };
    const tolerance = shippingReportTolerance(reference);
    expect(assessShippingReportPoint({ ...point, measured: reference + tolerance * .9999999 }, true)).toBe('inside');
    expect(assessShippingReportPoint({ ...point, measured: reference + tolerance * 1.0000001 }, true)).toBe('outside');
  });
  it('does not copy factory +/-0.25 judgement to the public +/-0.3 band', () => {
    const point = { ...parseShippingReport(view()).points[1], reference: 5, measured: 5.28, factoryResult: 2 };
    expect(assessShippingReportPoint(point, true)).toBe('inside');
    expect(point.factoryResult).toBe(2);
    expect(assessShippingReportPoint({ ...point, reference: 25, measured: 25.2 }, true)).toBe('inside');
    expect(assessShippingReportPoint({ ...point, reference: 30 }, true)).toBe('out-of-range');
    expect(assessShippingReportPoint(point, false)).toBe('unavailable');
  });
  it('uses explicit angle tags, including the opposite stored order at No2/No4', () => {
    const data = view();
    data.setUint16(132 + 3 * 16 + 12, 45, true); data.setUint16(132 + 4 * 16 + 12, 0, true);
    expect(parseShippingReport(withCrc(data)).points.slice(3, 5).map((p) => p.direction)).toEqual([45, 0]);
  });
  it('preserves missing zero as null and never accepts missing PASS', () => {
    const data = view();
    data.setUint32(64, data.getUint32(64, true) & ~(1 << 6), true);
    for (let offset = 132; offset < 144; offset++) data.setUint8(offset, 0);
    data.setUint8(146, 0); data.setUint8(147, 0);
    const report = parseShippingReport(withCrc(data));
    expect(report.points[0].reference).toBeNull();
    expect(report.points[0].measured).toBeNull();
    expect(report.recordStatus).toBe(1);
    data.setUint8(146, 1);
    expect(() => parseShippingReport(withCrc(data))).toThrow('欠損値');
  });
  it.each(['short', 'crc', 'schema', 'reserved', 'nan', 'angle'])('fails closed for %s payloads', (kind) => {
    const data = view();
    if (kind === 'short') { expect(() => parseShippingReport(new DataView(data.buffer, 0, 287))).toThrow(); return; }
    if (kind === 'crc') data.setUint8(20, 99);
    if (kind === 'schema') data.setUint8(4, 2);
    if (kind === 'reserved') data.setUint8(277, 1);
    if (kind === 'nan') data.setFloat32(136, NaN, true);
    if (kind === 'angle') data.setUint16(160, 180, true);
    expect(() => parseShippingReport(kind === 'crc' ? data : withCrc(data))).toThrow();
  });
  it('does not extend the product specification for unknown models', () => {
    const data = view(); data.setUint8(41, 72);
    expect(() => parseShippingReport(withCrc(data))).toThrow('型式');
    data.setUint8(5, 0);
    for (const offset of [72, ...Array.from({ length: 9 }, (_, index) => 132 + index * 16)]) {
      data.setFloat32(offset + 8, 0, true); data.setUint8(offset + 15, 3);
    }
    expect(hasShippingReportPublicSpecification(parseShippingReport(withCrc(data)))).toBe(false);
  });
  it.each(['specification', 'tolerance', 'temperature'])('rejects contradictory %s semantics', (kind) => {
    const data = view();
    if (kind === 'specification') data.setUint8(147, 2);
    if (kind === 'tolerance') data.setFloat32(140, .25, true);
    if (kind === 'temperature') data.setUint8(103, 1);
    expect(() => parseShippingReport(withCrc(data))).toThrow();
  });
  it('never turns a contradictory completion mask into a confirmed record', () => {
    const data = view(); data.setUint16(60, 0x7fe, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
  });
  it('distinguishes an inconsistent manufacturing record from public point maths', () => {
    const data = view(); data.setUint16(62, 4, true);
    const report = parseShippingReport(withCrc(data));
    expect(report.recordStatus).toBe(2);
    expect(assessShippingReportPoint(report.points[1], true)).toBe('inside');
  });
  it('requires an exact control envelope and rejects unsupported READY versions', () => {
    const control = new DataView(new ArrayBuffer(20));
    control.setUint8(0, 1); control.setUint8(1, 2); control.setUint16(8, 288, true);
    control.setUint8(14, 1); control.setUint8(15, 0x10);
    expect(parseShippingReportControl(control).state).toBe(2);
    control.setUint8(16, 1); expect(() => parseShippingReportControl(control)).toThrow();
    control.setUint8(16, 0); control.setUint8(15, 0xf); expect(() => parseShippingReportControl(control)).toThrow();
  });
});

describe('saved manufacturing summaries', () => {
  const details = (data: DataView) => shippingInspectionDetails(parseShippingReport(withCrc(data)), true).map(row => row.value);
  it.each([1, 2, 4, 8, 16, 32])('rejects contradictory result bit %i even with a valid CRC', bit => {
    const data = view();
    data.setUint16(68, 63 ^ bit, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
    expect(details(data).slice(1)).toEqual(Array(3).fill('判定不可（記録不整合）'));
  });
  it.each([['J', '日本向け'], ['G', 'グローバル向け'], ['E', 'EU向け'], ['U', '米国向け'],
    ['C', '中国向け'], ['Z', '不明（コード 0x5A）'], ['\0', '不明（コード 0x00）']])('maps destination %s', (code, label) => {
    const data = view();
    data.setUint8(42, code.charCodeAt(0));
    expect(details(data)[0]).toBe(label);
  });
  it('distinguishes missing acceptance from a failed initial test', () => {
    const data = view();
    data.setUint16(56, 0x33, true);
    data.setUint16(60, 0, true);
    data.setUint16(68, 15, true);
    expect(details(data)).toEqual(['日本向け（登録未確認）', '未確認', '完了を確認できません', '合格']);
    data.setUint8(86, 2);
    data.setUint16(68, 6, true);
    expect(details(data)[3]).toBe('不合格');
    data.setUint8(86, 0);
    expect(details(data)[3]).toBe('記録不足／未判定');
  });
  it.each([[0, false], [1, false], [0, true], [1, true]] as const)(
    'blocks an accepted initial step with contradictory metric %i (missing=%s)', (index, absent) => {
      const data = view();
      const offset = 72 + index * 16;
      if (absent) {
        data.setUint32(64, 0x7fff ^ (1 << index), true);
        new Uint8Array(data.buffer, offset, 12).fill(0);
        data.setUint8(offset + 15, 0);
      }
      data.setUint8(offset + 14, absent ? 0 : 2);
      data.setUint16(68, 0x37 ^ (1 << index), true);
      expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
      expect(details(data).slice(1)).toEqual(Array(3).fill('判定不可（記録不整合）'));
    },
  );
  it('requires the completion flag when all required acceptance steps passed', () => {
    const data = view();
    data.setUint16(56, 0x37, true);
    data.setUint16(68, 0x1f, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
  });
  it('allows a rounded ppm pass when the stricter reference step is still open', () => {
    const data = view();
    data.setFloat32(72, 5, true);
    data.setFloat32(76, 5.250001, true);
    data.setFloat32(80, .3, true);
    data.setUint16(56, 0x37, true);
    data.setUint16(60, 0x5ff, true);
    data.setUint16(68, 0x1f, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(1);
    expect(details(data).slice(1)).toEqual(['合格', '完了を確認できません', '合格']);
  });
  it.each([0, 3])('keeps a present metric with unknown factory judgement %i undecided', code => {
    const data = view();
    data.setUint8(86, code);
    data.setUint16(68, 0x36, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(1);
    expect(details(data)[3]).toBe('記録不足／未判定');
  });
  it('does not lose independent results for a missing wind tunnel temperature', () => {
    const data = view();
    data.setUint32(64, 0x7ff7, true);
    data.setFloat32(120, 0, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(1);
    expect(details(data)).toEqual(['日本向け', '合格', '完了', '合格']);
  });
  it('requires a bound direction record for the saved correction and completed calibration', () => {
    const data = view();
    data.setUint16(56, 0x1f, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
    data.setUint16(56, 0x2f, true);
    expect(parseShippingReport(withCrc(data)).recordStatus).toBe(2);
  });
});
