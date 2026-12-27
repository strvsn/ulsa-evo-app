import { SENSOR_DATA_STALE_MS } from '../../hooks/ble/constants';
import { isZeroWindSpeed } from '../../utils/windDirectionDisplay';
import type { NumericRingBuffer, RingBuffer } from '../../utils/RingBuffer';
import { formatXAxisTimestampMs } from './lineChartAxis';
import { WIND_SPEED_SERIES, type WindSpeedSeriesVisibility, } from './windSpeedSeries';
import { TEMPERATURE_SERIES, type TemperatureSeriesKey, type TemperatureSeriesVisibility, } from './temperatureSeries';
export interface TooltipParam {
    dataIndex: number;
    value: number | [
        number,
        number
    ];
    seriesName: string;
}
export interface WindowedChartData {
    data: Array<[
        number,
        number
    ]>;
    timestamps: string[];
    min: number;
    max: number;
    xAxisMin: number;
    xAxisMax: number;
    tailMissing?: boolean;
    breaks?: Set<number>;
    truncated?: boolean;
}
export const getTooltipValue = (value: TooltipParam['value']): number => (Array.isArray(value) ? value[1] : value);
export const getWindowedChartData = (valueBuffer: NumericRingBuffer, timestampBuffer: RingBuffer<string>, timestampMsBuffer: RingBuffer<number>, timeWindowMs: number, collectLabels = true, directionSpeeds?: NumericRingBuffer, factor = 1): WindowedChartData => {
    const alignedCount = Math.min(valueBuffer.length, timestampBuffer.length, timestampMsBuffer.length);
    const latestTimestampMs = alignedCount > 0
        ? timestampMsBuffer.get(alignedCount - 1) ?? Date.now()
        : Date.now();
    const xAxisMax = latestTimestampMs;
    const xAxisMin = xAxisMax - timeWindowMs;
    const reversedData: Array<[
        number,
        number
    ]> = [];
    const reversedTimestamps: string[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let gap = false;
    let breaks: Set<number> | undefined;
    let tailMissing = false;
    for (let index = alignedCount - 1; index >= 0; index--) {
        const timestampMs = timestampMsBuffer.get(index);
        if (timestampMs === undefined || timestampMs > xAxisMax) {
            continue;
        }
        if (timestampMs < xAxisMin) {
            break;
        }
        const raw = valueBuffer.get(index);
        const speed = directionSpeeds?.get(index);
        if (raw === undefined || !Number.isFinite(raw) ||
            (directionSpeeds && (!Number.isFinite(speed) || isZeroWindSpeed(speed)))) {
            if (!reversedData.length)
                tailMissing = true;
            gap = true;
            continue;
        }
        const value = raw * factor;
        const next = reversedData[reversedData.length - 1];
        if (next && (gap || next[0] < timestampMs || next[0] - timestampMs >= SENSOR_DATA_STALE_MS ||
            (directionSpeeds && Math.abs(next[1] - value) > 180))) {
            (breaks ??= new Set()).add(reversedData.length);
        }
        gap = false;
        reversedData.push([timestampMs, value]);
        if (collectLabels)
            reversedTimestamps.push(timestampBuffer.get(index) ?? formatXAxisTimestampMs(timestampMs));
        if (value < min)
            min = value;
        if (value > max)
            max = value;
    }
    return {
        data: reversedData.reverse(), tailMissing,
        breaks: breaks && new Set(Array.from(breaks, i => reversedData.length - i)),
        truncated: alignedCount >= 6000 && (timestampMsBuffer.get(0) ?? 0) > xAxisMin + 1000,
        timestamps: reversedTimestamps.reverse(),
        min,
        max,
        xAxisMin,
        xAxisMax,
    };
};
export const getWindowedDataBounds = (windows: WindowedChartData[]): Pick<WindowedChartData, 'min' | 'max'> | null => {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let hasData = false;
    windows.forEach((windowed) => {
        if (windowed.data.length === 0)
            return;
        if (windowed.min < min)
            min = windowed.min;
        if (windowed.max > max)
            max = windowed.max;
        hasData = true;
    });
    return hasData ? { min, max } : null;
};
export const getWindSpeedWindowedSeries = ({ baseWindowedData, color, visibility, }: {
    baseWindowedData: WindowedChartData;
    color: string;
    visibility: WindSpeedSeriesVisibility;
}) => visibility.windSpeed
    ? [{ ...WIND_SPEED_SERIES[0], color, visible: true, windowedData: baseWindowedData }]
    : [];
export const getTemperatureWindowedSeries = ({ baseWindowedData, color, timeWindowMs, timestampBuffer, timestampMsBuffer, visibility, temperatureBuffer, }: {
    baseWindowedData: WindowedChartData;
    color: string;
    timeWindowMs: number;
    timestampBuffer: RingBuffer<string>;
    timestampMsBuffer: RingBuffer<number>;
    visibility: TemperatureSeriesVisibility;
    temperatureBuffer: NumericRingBuffer;
}) => {
    const buffers: Record<TemperatureSeriesKey, NumericRingBuffer> = {
        temperature: temperatureBuffer,
    };
    return TEMPERATURE_SERIES.filter(series => visibility[series.key]).map((series) => ({
        ...series,
        color: series.key === 'temperature' ? color : series.color,
        visible: visibility[series.key],
        windowedData: series.key === 'temperature'
            ? baseWindowedData
            : getWindowedChartData(buffers[series.key], timestampBuffer, timestampMsBuffer, timeWindowMs, false),
    }));
};
