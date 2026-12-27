import { useMemo } from 'react';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption, CustomSeriesRenderItem } from 'echarts';
import { DEFAULT_ULSA_THEME_INDEX, themes } from '../../constants/themes';
import type { ShippingReport } from '../../types/shippingReport';
import {
  assessShippingReportPoint, hasShippingReportPublicSpecification,
  shippingReportPointLabel, shippingReportTolerance, specificationMax, specificationPolygon,
} from '../../services/ble/shippingReportDisplay';

export const buildShippingReportChartOption = (report: ShippingReport, themeIndex: number): EChartsOption => {
  const theme = themes[themeIndex] ?? themes[DEFAULT_ULSA_THEME_INDEX];
  const text = theme.isLight ? '#243740' : '#e7f4f4';
  const knownSpecification = hasShippingReportPublicSpecification(report);
  const gridLine = theme.isLight ? '#b8c8cc' : '#46606a';
  const renderBand: CustomSeriesRenderItem = (_params, api) => ({
    type: 'polygon',
    shape: { points: specificationPolygon
      .map((point) => api.coord(point)) },
    style: { fill: theme.isLight ? 'rgba(16,130,102,.17)' : 'rgba(94,234,212,.18)' },
    silent: true,
  });
  const points = report.points.filter((point) => point.reference !== null && point.measured !== null);
  // Five symmetric ticks. Leave room for the marker when a result reaches the edge.
  const peak = Math.max(0, ...points.map(point => Math.abs(point.measured! - point.reference!)));
  const interval = Math.max(1, Math.ceil(peak * 1.1 / 2));
  const extent = 2 * interval;
  return {
    animation: false,
    aria: { enabled: true, label: { description: '保存済み風速検査。横軸は基準風速、縦軸はULSA値から基準値を引いた誤差。' + (knownSpecification ? '塗りつぶしは公表製品仕様帯。' : '公表製品仕様との比較はありません。') + '詳細は続く数値表を参照してください。' } },
    grid: { left: 57, right: 16, top: 25, bottom: 57 },
    xAxis: { type: 'value', name: '基準風速 [m/s]', nameLocation: 'middle', nameGap: 32,
      min: Math.min(0, ...points.map(point => point.reference!)), max: Math.max(specificationMax, ...points.map((point) => point.reference!)),
      splitLine: { lineStyle: { color: gridLine } },
      axisLabel: { color: text }, nameTextStyle: { color: text } },
    yAxis: { type: 'value', name: '誤差 [m/s]', nameTextStyle: { color: text },
      min: -extent, max: extent, interval,
      axisLabel: { color: text }, splitLine: { lineStyle: { color: gridLine } } },
    tooltip: { trigger: 'item', renderMode: 'richText', formatter: (item) => {
      const entry = Array.isArray(item) ? item[0] : item;
      if (!entry || !Array.isArray(entry.value)) return '製品仕様帯';
      return `${entry.name}\n基準 ${entry.value[0]} m/s\n誤差 ${Number(entry.value[1]).toFixed(3)} m/s`;
    } },
    series: [
      ...(knownSpecification ? [{ type: 'custom' as const, name: '製品仕様帯', renderItem: renderBand,
        data: [0], z: 0, tooltip: { show: false } }] : []),
      { type: 'scatter', name: '保存済み検査点', symbolSize: 10, z: 2,
        data: points.map((point) => {
          const assessment = assessShippingReportPoint(point, knownSpecification && report.recordStatus !== 2);
          return {
            name: shippingReportPointLabel(point), value: [point.reference!, point.measured! - point.reference!],
            symbol: assessment === 'out-of-range' ? 'path://M-6,-6L6,6M-6,6L6,-6'
              : point.testNumber === 0 ? 'diamond' : point.direction === 45 ? 'triangle' : 'circle',
            itemStyle: { color: assessment === 'inside' ? (theme.isLight ? '#08795f' : '#5eead4')
              : assessment === 'outside' ? (theme.isLight ? '#ba3030' : '#ff9b8e') : '#8b949b',
            borderColor: text, borderWidth: 1 },
          };
        }),
        markLine: { silent: true, symbol: 'none', label: { show: false },
          lineStyle: { color: text, opacity: .45 }, data: [{ yAxis: 0 }] },
      },
    ],
  };
};

export const ShippingReportChart = ({ report, themeIndex }: { report: ShippingReport; themeIndex: number }) => {
  const option = useMemo(() => buildShippingReportChartOption(report, themeIndex), [report, themeIndex]);
  const knownExcluded = hasShippingReportPublicSpecification(report) && report.recordStatus !== 2 &&
    report.points.some(point => assessShippingReportPoint(point, true) === 'out-of-range');
  return <figure className="shipping-report-figure">
    <ReactECharts option={option} notMerge style={{ width: '100%', height: 290 }} opts={{ renderer: 'canvas' }} />
    <figcaption className="shipping-report-speed-legend">
      <span>● 風向0°</span>
      <span>▲ 風向45°（ピラー影響方向）</span>
      <span>◆ 無風（ゼロフロー較正）</span>
      {knownExcluded && <span>× 比較対象外</span>}
    </figcaption>
    {hasShippingReportPublicSpecification(report) && <p>緑の帯は、公表製品仕様で許容される誤差の範囲です。<br />基準風速が6 m/s以下では±{shippingReportTolerance(0)} m/s、<wbr />6 m/sを超え25 m/sまでは基準風速の±5%です。</p>}
  </figure>;
};
