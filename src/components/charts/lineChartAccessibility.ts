const TIME_SCALE_LABELS = {
  '10s': '10秒間',
  '1m': '1分間',
  '10m': '10分間',
} as const;

type LineChartAccessibilitySummaryInput = {
  name: string;
  unit: string;
  timeScale: keyof typeof TIME_SCALE_LABELS;
  data: Array<[number, number]>;
  bounds?: { min: number; max: number; tailMissing?: boolean; truncated?: boolean };
};

const formatValue = (value: number, unit: string): string => {
  const decimals = unit.trim() === '°' ? 0 : value >= 100 ? 1 : 2;
  return `${value.toFixed(decimals)}${unit}`;
};

export const buildLineChartAccessibilitySummary = ({
  name,
  unit,
  timeScale,
  data,
  bounds,
}: LineChartAccessibilitySummaryInput): string => {
  // getWindowedChartData already filtered nonfinite samples and computed extrema.
  let count = data.length;
  let latest = data.at(-1)?.[1] ?? 0;
  let minimum = bounds?.min ?? Infinity;
  let maximum = bounds?.max ?? -Infinity;
  if (!bounds) {
    count = 0;
    for (const [, value] of data) {
      if (!Number.isFinite(value)) continue;
      latest = value;
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
      count++;
    }
  }
  const prefix = `${name}の${TIME_SCALE_LABELS[timeScale]}時系列グラフ。`;
  if (count === 0) return `${prefix}表示できるデータはありません。`;

  const history = bounds?.truncated ? '履歴の一部のみ表示。' : '';
  const current = bounds?.tailMissing ? '現在は欠測、最後の受信値' : '最新値';
  return `${prefix}${history}${count}点。${current}${formatValue(latest, unit)}、最小値${formatValue(minimum, unit)}、最大値${formatValue(maximum, unit)}。`;
};

type LineChartTooltipInput = {
  params: TooltipParam[];
  selectedChart: 'windSpeed' | 'windDirection' | 'temperature' | 'soundSpeed';
  timestamps: string[];
  unit: string;
};

export const buildLineChartTooltipHtml = ({
  params,
  selectedChart,
  timestamps,
  unit,
}: LineChartTooltipInput): string => {
  const firstParam = params[0];
  if (!firstParam) return '';
  const timestampMs = Array.isArray(firstParam.value) ? firstParam.value[0] : undefined;
  const originalTime = typeof timestampMs === 'number' && Number.isFinite(timestampMs)
    ? formatXAxisTimestampMs(timestampMs)
    : timestamps[firstParam.dataIndex] || '';
  const lines = params.map((param) => {
    const value = getTooltipValue(param.value);
    if (!Number.isFinite(value)) return '';
    const formatted = selectedChart === 'windDirection'
      ? Math.round(value).toString()
      : selectedChart === 'windSpeed' ? value.toFixed(unit.trim() === 'cm/s' ? 0 : 2) : value.toFixed(1);
    return `${param.seriesName}: ${formatted}${unit}`;
  });
  if (!lines.some(Boolean)) return '';
  return `${originalTime}<br/>${lines.filter(Boolean).join('<br/>')}`;
};
import { formatXAxisTimestampMs } from './lineChartAxis';
import { getTooltipValue, type TooltipParam } from './lineChartData';
