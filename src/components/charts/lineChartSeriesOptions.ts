import type { WindowedChartData } from './lineChartData';

// Keep statistics and exports free of sentinel points. Disable downsampling only
// on broken lines so that LTTB cannot discard the null between two observations.
export const plotValues = ({ data, breaks }: WindowedChartData) => {
  if (!breaks?.size && data.length !== 1) return { data };
  const points: (number[] | { value: number[]; symbol: string; symbolSize: number })[] = [];
  data.forEach((value, i) => {
    if (breaks?.has(i)) points.push([value[0], NaN]);
    const single = (!i || breaks?.has(i)) && (i === data.length - 1 || breaks?.has(i + 1));
    points.push(single ? { value, symbol: 'circle', symbolSize: 5 } : value);
  });
  return breaks?.size ? { data: points, sampling: 'none', connectNulls: false, showSymbol: true } : { data: points };
};

type WindowedSeries = {
  key: string;
  name: string;
  color: string;
  visible: boolean;
  windowedData: WindowedChartData;
};

export const buildWindSpeedChartSeries = (
  seriesList: WindowedSeries[],
  baseSeriesOption: object
) => seriesList
  .filter((series) => series.visible && (series.key === 'windSpeed' || series.windowedData.data.length > 0))
  .map((series) => series.key === 'windSpeed'
    ? {
      ...baseSeriesOption,
      yAxisIndex: 0,
      ...plotValues(series.windowedData),
    }
    : {
      name: series.name,
      type: 'line',
      smooth: true,
      symbol: 'none',
      sampling: 'lttb',
      yAxisIndex: 0,
      lineStyle: { color: series.color, width: 1.8 },
      ...plotValues(series.windowedData),
    });

export const buildTemperatureChartSeries = (
  seriesList: WindowedSeries[],
  baseSeriesOption: object
) => seriesList
  .filter((series) => series.visible)
  .map((series) => series.key === 'temperature'
    ? {
      ...baseSeriesOption,
      yAxisIndex: 0,
      ...plotValues(series.windowedData),
    }
    : {
      name: series.name,
      type: 'line',
      smooth: true,
      symbol: 'none',
      sampling: 'lttb',
      yAxisIndex: 0,
      connectNulls: false,
      lineStyle: { color: series.color, width: 1.8, type: 'dashed' },
      ...plotValues(series.windowedData),
    });
