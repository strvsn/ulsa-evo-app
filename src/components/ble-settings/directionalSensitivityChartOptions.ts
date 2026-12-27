import type { EChartsOption } from 'echarts';
import { DEFAULT_ULSA_THEME_INDEX, themes } from '../../constants/themes';
import type { DirectionalSensitivityPoint, DirectionalSensitivityReference } from '../../types/directionalSensitivityReference';

export const directionalSensitivityAtAngle = (reference: DirectionalSensitivityReference, angle: number): DirectionalSensitivityPoint =>
  reference.points[((Math.round(angle) % 360) + 360) % 360];

export const formatDirectionalSensitivityPoint = (point: DirectionalSensitivityPoint): string =>
  `${point.angle}°\n平均 ${point.mean.toFixed(2)}%`;

export const buildDirectionalSensitivityChartOption = (reference: DirectionalSensitivityReference, themeIndex: number): EChartsOption => {
  const theme = themes[themeIndex] ?? themes[DEFAULT_ULSA_THEME_INDEX];
  const text = theme.isLight ? '#243740' : '#e7f4f4';
  const line = theme.isLight ? '#245d91' : '#9dcfff';
  const grid = theme.isLight ? '#b8c8cc' : '#46606a';
  const closed = [...reference.points, { ...reference.points[0], angle: 360 }];
  return {
    animation: false,
    aria: { enabled: true, label: { description: '共通補正モデルから求めた参考推定。モデルデータの平均曲線のみを表示します。角度は本体基準で0度が上、時計回り。径方向は70から105パーセント、5パーセント刻みの拡大表示。中心は70パーセントで0パーセント原点ではありません。各個体の全周平均を100パーセントとした相対風速感度です。補正後の実測や接続個体の出荷成績、絶対精度ではありません。方向ごとの数値はグラフ上で確認できます。' } },
    polar: { center: ['50%', '51%'], radius: '65%' },
    angleAxis: { type: 'value', min: 0, max: 360, interval: 45, startAngle: 90, clockwise: true,
      axisLabel: { color: text, fontSize: 11, margin: 4, formatter: (value: number) => value === 360 ? '' : `${value}°` },
      axisLine: { lineStyle: { color: grid } }, splitLine: { lineStyle: { color: grid } } },
    radiusAxis: { type: 'value', min: 70, max: 105, interval: 5,
      axisLabel: { color: text, fontSize: 11, formatter: '{value}%', showMinLabel: true, showMaxLabel: true, hideOverlap: true, margin: 4,
        textBorderColor: theme.isLight ? '#f8fbfc' : '#13242e', textBorderWidth: 3 },
      axisLine: { lineStyle: { color: grid } }, splitLine: { lineStyle: { color: grid } } },
    tooltip: { trigger: 'axis', triggerOn: 'mousemove|click|mousewheel', renderMode: 'richText',
      axisPointer: { type: 'line' }, formatter: (items) => {
        const item = Array.isArray(items) ? items[0] : items;
        if (!item || !Array.isArray(item.value)) return '';
        return formatDirectionalSensitivityPoint(directionalSensitivityAtAngle(reference, Number(item.value[1])));
      } },
    series: [
      { type: 'line', coordinateSystem: 'polar', name: '参考モデルの風速感度',
        data: closed.map((point) => [point.mean, point.angle]), encode: { radius: 0, angle: 1 },
        showSymbol: false, smooth: true, lineStyle: { color: line, width: 2.5 }, z: 2 },
    ],
  };
};
