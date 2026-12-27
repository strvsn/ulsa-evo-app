import { describe, expect, it } from 'vitest';
import { buildLineChartAccessibilitySummary, buildLineChartTooltipHtml } from './lineChartAccessibility';

describe('buildLineChartAccessibilitySummary', () => {
  it('describes an empty chart without inventing values', () => {
    expect(buildLineChartAccessibilitySummary({
      name: '風速', unit: ' m/s', timeScale: '1m', data: [],
    })).toBe('風速の1分間時系列グラフ。表示できるデータはありません。');
  });

  it('describes the latest, minimum, and maximum values', () => {
    expect(buildLineChartAccessibilitySummary({
      name: '風向', unit: '°', timeScale: '10s', data: [[1, 358], [2, 2], [3, 12]],
    })).toBe('風向の10秒間時系列グラフ。3点。最新値12°、最小値2°、最大値358°。');
  });

  it('formats tooltip values consistently with the visual chart', () => {
    expect(buildLineChartTooltipHtml({
      selectedChart: 'windSpeed',
      timestamps: ['12:00:00'],
      unit: ' m/s',
      params: [{
        dataIndex: 0,
        seriesName: '風速',
        value: [Date.UTC(2026, 0, 1, 3, 0, 0), 1.234],
      }],
    })).toContain('風速: 1.23 m/s');
  });
});

import { NumericRingBuffer, RingBuffer } from '../../utils/RingBuffer';
import { getWindowedChartData } from './lineChartData';
import { plotValues } from './lineChartSeriesOptions';

const line = (samples: number[], speeds?: number[], times?: number[], factor = 1) => {
  const v = new NumericRingBuffer(20), s = new NumericRingBuffer(20);
  const t = new RingBuffer<string>(20), ms = new RingBuffer<number>(20);
  samples.forEach((value, i) => { v.push(value); s.push(speeds?.[i] ?? 1); t.push(String(i)); ms.push(times?.[i] ?? 100 * i); });
  return getWindowedChartData(v, t, ms, 10000, true, speeds ? s : undefined, factor);
};
it('breaks only the rendered line at missing samples, silence, calm or north', () => {
  for (const input of [line([18, NaN, 24]), line([18, 24], undefined, [1000, 5500]),
    line([359, 1], [1, 1]), line([1, 359], [1, 1]), line([18, 137, 24], [1, 0, 2])]) {
    expect(input.data).toHaveLength(2);
    const plot = plotValues(input);
    expect(plot.data).toHaveLength(3);
    expect(plot.data[1]).toEqual([input.data[1][0], NaN]);
    expect(plot.data[0]).toHaveProperty('symbol', 'circle');
  }
  expect(plotValues(line([0, 180], [1, 1])).data).toHaveLength(2);
  expect(line([5], undefined, undefined, 3.6).max).toBe(18);
});
it('does not present a stale tail as latest or format a missing point', () => {
  const bounds = line([12, NaN]);
  expect(buildLineChartAccessibilitySummary({ name: '風向', unit: '°', timeScale: '1m', bounds,
    data: bounds.data })).toContain('現在は欠測');
  expect(buildLineChartTooltipHtml({ selectedChart: 'windDirection', unit: '°', timestamps: [],
    params: [{ seriesName: '風向', value: [10, NaN], dataIndex: 0 }] })).toBe('');
});
