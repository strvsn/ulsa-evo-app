import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import reference from '../../data/directionalSensitivityReference.json';
import { ShippingReportPanel } from './ShippingReportPanel';
import { buildDirectionalSensitivityChartOption, directionalSensitivityAtAngle, formatDirectionalSensitivityPoint } from './directionalSensitivityChartOptions';

const chart = vi.hoisted(() => ({ events: null as Record<string, (event: unknown) => void> | null }));
vi.mock('echarts-for-react', () => ({ default: ({ onEvents }: { onEvents?: typeof chart.events }) => {
  chart.events = onEvents ?? null;
  return <div data-testid="reference-chart" />;
} }));
beforeEach(() => { chart.events = null; });

describe('static nine-unit directional sensitivity reference', () => {
  it('uses the complete real aggregate without manufacturing a missing individual record', () => {
    expect(reference.schemaVersion).toBe(1);
    expect(reference.normalization).toBe('per-unit-angular-mean');
    expect(reference.unitCount).toBe(9);
    expect(reference.lutSha256).toMatch(/^[a-f0-9]{64}$/i);
    expect(reference.points).toHaveLength(360);
    reference.points.forEach((point, index) => {
      expect(point.angle).toBe(index); expect(point.count).toBe(9);
      expect(Number.isFinite(point.mean) && Number.isFinite(point.min) && Number.isFinite(point.max)).toBe(true);
      expect(point.min).toBeGreaterThanOrEqual(0);
      expect(point.mean).toBeGreaterThanOrEqual(point.min);
      expect(point.mean).toBeLessThanOrEqual(point.max);
    });
    expect(reference.points.reduce((sum, point) => sum + point.mean, 0) / 360).toBeCloseTo(100, 5);
    expect(Math.min(...reference.points.map((point) => point.mean))).toBeCloseTo(99.2226905114, 8);
    expect(Math.max(...reference.points.map((point) => point.mean))).toBeCloseTo(100.7387637112, 8);
    expect(Math.min(...reference.points.map((point) => point.min))).toBeCloseTo(96.6713788183, 8);
    expect(Math.max(...reference.points.map((point) => point.max))).toBeCloseTo(104.5020767773, 8);
    expect(reference.windTunnel.outputPercent).toBe(20);
    expect(reference.windTunnel.estimatedWindMps).toBe(11.8);
    expect(reference.windTunnel.observedReferenceMeanMps).toBeCloseTo(11.9249871873, 8);
    expect(reference.windTunnel.observedReferenceMinMps).toBe(11.85);
    expect(reference.windTunnel.observedReferenceMaxMps).toBe(11.98);
  });
  it('uses a fixed 70–105 percent scale with five-percent ticks and only a smoothed mean line preserving every value', () => {
    const option = buildDirectionalSensitivityChartOption(reference, 7);
    expect(option.animation).toBe(false);
    expect(option.angleAxis).toMatchObject({ min: 0, max: 360, startAngle: 90, clockwise: true });
    expect(option.radiusAxis).toMatchObject({ min: 70, max: 105, interval: 5, axisLabel: { hideOverlap: true } });
    expect((option.radiusAxis as { min: number }).min).toBeLessThan(Math.min(...reference.points.map((point) => point.min)));
    expect((option.radiusAxis as { max: number }).max).toBeGreaterThan(Math.max(...reference.points.map((point) => point.max)));
    expect(option.aria).toMatchObject({ label: { description: expect.stringContaining('5パーセント刻みの拡大表示') } });
    expect(option.aria).toMatchObject({ label: { description: expect.stringContaining('中心は70パーセントで0パーセント原点ではありません') } });
    expect(option.aria).toMatchObject({ label: { description: expect.stringContaining('モデルデータの平均曲線のみを表示') } });
    const series = option.series as Array<{ type: string; data: number[][]; smooth?: boolean; showSymbol?: boolean }>;
    expect(series.map((entry) => entry.type)).toEqual(['line']);
    expect(series[0]).toMatchObject({ smooth: true, showSymbol: false });
    expect(series[0].data).toEqual([...reference.points.map((point) => [point.mean, point.angle]), [reference.points[0].mean, 360]]);
    expect(JSON.stringify(option)).not.toMatch(/平滑化|参考範囲|最小|最大|全周平均100%|dashed/);
    expect(JSON.stringify(option)).not.toMatch(/コンパス|GNSS|LIVE|±5%|9台|台数|n\s*=/);
  });
  it('shows only the unchanged mean in the tooltip, including the 360 degree seam', () => {
    const option = buildDirectionalSensitivityChartOption(reference, 3);
    const tooltip = option.tooltip as { triggerOn: string; formatter: (items: unknown) => string };
    expect(tooltip.triggerOn).toBe('mousemove|click|mousewheel');
    expect(tooltip.formatter([{ value: [100, 90] }])).toBe(formatDirectionalSensitivityPoint(reference.points[90]));
    expect(tooltip.formatter([{ value: [100, 360] }])).toBe(formatDirectionalSensitivityPoint(reference.points[0]));
    for (const point of reference.points) {
      expect(formatDirectionalSensitivityPoint(point)).toBe(`${point.angle}°\n平均 ${point.mean.toFixed(2)}%`);
      expect(formatDirectionalSensitivityPoint(point)).not.toMatch(/最小|最大|9台|台数|n\s*=/);
    }
    expect(directionalSensitivityAtAngle(reference, -1)).toBe(reference.points[359]);
  });
  it.each(['idle', 'disconnected'] as const)('is visible in %s without starting any BLE report read', (status) => {
    const load = vi.fn();
    render(<ShippingReportPanel state={{ status, report: null, message: null }} onLoad={load} themeIndex={7} />);
    const panel = within(screen.getByTestId('directional-sensitivity-reference'));
    expect(panel.getByRole('heading', { name: '風速感度チャート' })).toBeVisible();
    expect(panel.getByText(/複数台の開発サンプル.*参考モデル.*接続中の本体の検査結果や補正後の実測値ではありません/)).toBeVisible();
    expect(panel.queryByText(/各本体の全方向の平均を100%/)).toBeNull();
    expect(panel.getByTestId('directional-sensitivity-scale')).toHaveTextContent('拡大表示：径方向70〜105%（5%刻み）');
    expect(panel.getByTestId('directional-sensitivity-scale')).toHaveTextContent('中心は70%です（0%原点ではありません）');
    expect(panel.queryByText(/本体との通信は行わず|風洞出力|関連ログ/)).toBeNull();
    expect(panel.getByText('━ 参考モデルの風速感度')).toBeVisible();
    expect(panel.queryByText(/平滑化|参考範囲|最小〜最大|┄/)).toBeNull();
    expect(screen.getByTestId('directional-sensitivity-reference')).not.toHaveTextContent(/9台|台数|n\s*=|集計ID|共通WLUT識別|実測POST|元資料の期間|モデル作成/);
    expect(screen.getByTestId('directional-sensitivity-reference').querySelector('details')).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
  it('reflects pointer selection in accessible values and supports keyboard selection without reading the device', () => {
    const load = vi.fn();
    render(<ShippingReportPanel state={{ status: 'idle', report: null, message: null }} onLoad={load} themeIndex={3} />);
    act(() => chart.events!.updateAxisPointer({ axesInfo: [{ axisDim: 'angle', value: 90 }] }));
    expect(screen.queryByRole('status')).toBeNull();
    const chartGroup = screen.getByRole('group', { name: '本体基準の相対風速感度チャート' });
    fireEvent.keyDown(chartGroup, { key: 'ArrowRight' });
    const values = within(chartGroup);
    expect(values.getByText('91°')).toBeVisible();
    fireEvent.keyDown(chartGroup, { key: 'End' }); expect(values.getByText('359°')).toBeVisible();
    fireEvent.keyDown(chartGroup, { key: 'ArrowRight' }); expect(values.getByText('0°')).toBeVisible();
    fireEvent.keyDown(chartGroup, { key: 'ArrowLeft' }); expect(values.getByText('359°')).toBeVisible();
    fireEvent.keyDown(chartGroup, { key: 'Home' }); expect(values.getByText('0°')).toBeVisible();
    fireEvent.blur(chartGroup);
    expect(values.queryByRole('status')).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});
