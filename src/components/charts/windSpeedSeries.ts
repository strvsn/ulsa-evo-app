export type WindSpeedSeriesKey = 'windSpeed';
export type WindSpeedSeriesVisibility = Record<WindSpeedSeriesKey, boolean>;

export const WIND_SPEED_SERIES: Array<{
  key: WindSpeedSeriesKey;
  name: string;
  color: string;
}> = [
  { key: 'windSpeed', name: '風速', color: '#0A84FF' },
];

export const DEFAULT_WIND_SPEED_SERIES_VISIBILITY: WindSpeedSeriesVisibility = {
  windSpeed: true,
};
