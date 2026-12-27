import { createRef, useRef, useMemo, useCallback, forwardRef, useImperativeHandle, useEffect } from 'react';
import ReactECharts from 'echarts-for-react';
import { convertWindSpeed, displaySpeedMps, formatLiveSpeed, type WindSpeedUnit } from '../../utils/windSpeedConverter';
import { DEFAULT_ULSA_THEME_INDEX, themes } from '../../constants/themes';
import type { DisplaySampleListener } from '../../hooks/ble/types';

import { GAUGE_MIN } from './gaugeScale';

export type GaugeType = keyof typeof GAUGE_MIN;

interface GaugeChartProps {
  selectedGauge: GaugeType;
  windSpeed: number | null;
  windSpeedUnit: WindSpeedUnit;
  temperature: number | null;
  soundSpeed: number | null;
  containerSize?: number;
  themeIndex?: number;
  windSpeedMax?: number;
  temperatureMax?: number;
  soundSpeedMax?: number;
  subscribeDisplaySamples?: (listener: DisplaySampleListener) => () => void;
}

export interface GaugeChartRef {
  resize: () => void;
  dispose: () => void;
}

interface GaugeGraphicElement {
  type: 'text';
  left: string;
  top: string;
  style: {
    text: string;
    fontSize: number;
    fontWeight: number;
    fill: string;
    fontFamily: string;
  };
}

interface GaugeDisplayState {
  rawValue: number;
  displayValue: number;
  hasValue: boolean;
  name: string;
  unit: string;
  min: number;
  max: number;
  displayMin: number;
  color: string;
  gradient: string[];
  formattedValue: string;
  ariaDescription: string;
}

const gaugeText = (display: GaugeDisplayState) => {
  if (!display.hasValue) return '{value|--}';
  const text = Array.from(display.formattedValue, glyph =>
    glyph === '.' ? '{point|.}' : `{digit|${glyph}}`).join('');
  return `${text}\n{unit|${display.unit}}`;
};

const gaugeData = (display: GaugeDisplayState) => [{
  value: Math.min(Math.max(display.rawValue, display.min), display.max),
  name: display.name,
}];

// Center only visible cells, like the radial gauge. Padding shifts short values.
const gaugeReadoutStyles = (size: number, color: string) => {
  const value = {
    fontSize: size,
    fontWeight: 700,
    color,
    lineHeight: size,
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif',
  };
  return {
    value,
    digit: { ...value, width: size * 0.63 },
    point: { ...value, width: size * 0.28 },
  };
};

/**
 * ゲージチャートコンポーネント
 * 風速・音仮温度・音速を円形ゲージで表示
 */
const GaugeChart = forwardRef<GaugeChartRef, GaugeChartProps>(({
  selectedGauge,
  windSpeed,
  windSpeedUnit,
  temperature,
  soundSpeed,
  containerSize = 400,
  themeIndex = DEFAULT_ULSA_THEME_INDEX,
  windSpeedMax = 5,
  temperatureMax = 35,
  soundSpeedMax = 360,
  subscribeDisplaySamples,
}, ref) => {
  const chartRef = useRef<ReactECharts | null>(null);
  const disposedRef = useRef(false);
  // The local cache belongs to the display subscription. A new or resumed
  // connection starts empty until its first frame, including on a tab change.
  const live = useMemo(() => ({
    subscribe: subscribeDisplaySamples,
    values: createRef<Pick<GaugeChartProps, 'windSpeed' | 'temperature' | 'soundSpeed'>>(),
  }), [subscribeDisplaySamples]);
  const directValues = useMemo(() => subscribeDisplaySamples
    ? null
    : { windSpeed, temperature, soundSpeed },
  [subscribeDisplaySamples, windSpeed, temperature, soundSpeed]);

  // コンテナサイズに応じたスケール係数
  const scale = containerSize / 400;
  const fontSize = {
    name: Math.max(Math.round(16 * scale), 11),
    axisLabel: Math.max(Math.round(18 * scale), 12),
    value: Math.max(Math.round(50 * scale), 28),
  };
  const gaugeWidth = Math.max(Math.round(24 * scale), 14);

  // テーマごとのゲージ色を取得
  const currentTheme = themes[themeIndex] || themes[DEFAULT_ULSA_THEME_INDEX];
  const textColor = currentTheme.isLight ? 'rgba(0, 0, 0, 0.85)' : 'rgba(255, 255, 255, 0.9)';
  const axisLabelColor = currentTheme.isLight ? 'rgba(0, 0, 0, 0.75)' : 'rgba(255, 255, 255, 0.9)';
  const axisLineColor = currentTheme.isLight ? 'rgba(0, 0, 0, 0.15)' : 'rgba(255, 255, 255, 0.3)';

  const disposeGaugeChartInstance = useCallback((chart: ReactECharts | null = chartRef.current) => {
    if (disposedRef.current) return;
    disposedRef.current = true;

    try {
      const instance = chart?.getEchartsInstance();
      if (instance && !instance.isDisposed()) {
        instance.dispose();
      }
    } catch {
      // ECharts may already be detached during React unmount.
    }
  }, []);

  useImperativeHandle(ref, () => ({
    resize: () => {
      if (disposedRef.current) return;
      chartRef.current?.getEchartsInstance()?.resize();
    },
    dispose: () => {
      disposeGaugeChartInstance();
    }
  }), [disposeGaugeChartInstance]);

  useEffect(() => {
    const chart = chartRef.current;
    return () => {
      disposeGaugeChartInstance(chart);
    };
  }, [disposeGaugeChartInstance]);

  const getGaugeDisplayState = useCallback((): GaugeDisplayState => {
    const {
      windSpeed: displayedWindSpeed,
      temperature: displayedTemperature,
      soundSpeed: displayedSoundSpeed,
    } = directValues ?? live.values.current ?? { windSpeed: null, temperature: null, soundSpeed: null };
    let value = 0;
    let displayValue = 0;
    let color = '';
    let gradient = ['', ''];
    let name = '';
    let unit = '';
    let max = 100;
    const min = GAUGE_MIN[selectedGauge];
    let hasValue = true;

    switch (selectedGauge) {
      case 'windSpeed':
        hasValue = displayedWindSpeed !== null && Number.isFinite(displayedWindSpeed);
        value = displaySpeedMps(displayedWindSpeed) ?? min;
        displayValue = convertWindSpeed(value, windSpeedUnit);
        color = currentTheme.gaugeColors.windSpeed.color;
        gradient = currentTheme.gaugeColors.windSpeed.gradient;
        name = '風速';
        unit = windSpeedUnit;
        max = windSpeedMax;
        break;
      case 'temperature':
        hasValue = displayedTemperature !== null && Number.isFinite(displayedTemperature);
        value = displayedTemperature ?? min;
        displayValue = displayedTemperature ?? 0;
        color = currentTheme.gaugeColors.temperature.color;
        gradient = currentTheme.gaugeColors.temperature.gradient;
        name = '音仮温度';
        unit = '°C';
        max = temperatureMax;
        break;
      case 'soundSpeed':
        hasValue = displayedSoundSpeed !== null && Number.isFinite(displayedSoundSpeed);
        value = displayedSoundSpeed ?? min;
        displayValue = displayedSoundSpeed ?? 0;
        color = currentTheme.gaugeColors.soundSpeed.color;
        gradient = currentTheme.gaugeColors.soundSpeed.gradient;
        name = '音速';
        unit = 'm/s';
        max = soundSpeedMax;
        break;
    }

    const accessibleDisplayValue = selectedGauge === 'windSpeed'
      ? formatLiveSpeed(value, windSpeedUnit)
      : displayValue.toFixed(1);
    const ariaDescription = hasValue
      ? `${name}ゲージ。現在値は${accessibleDisplayValue} ${unit}です。`
      : `${name}ゲージ。表示できるデータはありません。`;

    return {
      rawValue: hasValue ? value : min,
      displayValue,
      hasValue,
      name,
      unit,
      min,
      max,
      displayMin: selectedGauge === 'windSpeed' ? convertWindSpeed(min, windSpeedUnit) : min,
      color,
      gradient,
      formattedValue: hasValue ? accessibleDisplayValue : '--',
      ariaDescription,
    };
  }, [
    currentTheme,
    directValues,
    live,
    selectedGauge,
    soundSpeedMax,
    temperatureMax,
    windSpeedMax,
    windSpeedUnit,
  ]);

  const getGaugeOption = useCallback(() => {
    const display = getGaugeDisplayState();
    const text = gaugeText(display);
    const graphicElements: GaugeGraphicElement[] = [
      {
        type: 'text',
        left: 'center',
        top: '32%',
        style: {
          text: display.name,
          fontSize: fontSize.name,
          fontWeight: 500,
          fill: textColor,
          fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif'
        }
      }
    ];

    return {
      animationDuration: 50,
      animationDurationUpdate: 0,
      animationEasing: 'linear' as const,
      aria: {
        enabled: true,
        decal: { show: false },
        label: {
          enabled: true,
        description: display.ariaDescription,
        },
      },
      silent: selectedGauge !== 'windSpeed',
      series: [
        {
          type: 'gauge',
          startAngle: 240,
          endAngle: -60,
          min: display.min,
          max: display.max,
          radius: '80%',
          center: ['50%', '50%'],
          silent: selectedGauge !== 'windSpeed',
          pointer: {
            show: false
          },
          progress: {
            show: true,
            overlap: false,
            roundCap: true,
            clip: false,
            itemStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 1,
                y2: 0,
                colorStops: [
                  { offset: 0, color: display.gradient[0] },
                  { offset: 1, color: display.gradient[1] }
                ]
              },
              shadowColor: display.color + '40',
              shadowBlur: 20,
              shadowOffsetY: 5
            },
            width: gaugeWidth
          },
          axisLine: {
            show: true,
            roundCap: true,
            lineStyle: {
              width: gaugeWidth,
              color: [[1, axisLineColor]]
            }
          },
          splitLine: {
            show: false
          },
          axisTick: {
            show: false
          },
          axisLabel: {
            show: true,
            distance: 15,
            color: axisLabelColor,
            fontSize: fontSize.axisLabel,
            fontWeight: 600,
            fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif',
            formatter: (value: number) => {
              // 最小値のみ表示（最大値はボタンで管理）
              if (value === display.min) {
                return Math.round(display.displayMin).toString();
              }
              return '';
            }
          },
          title: {
            show: false
          },
          detail: {
            valueAnimation: false,
            formatter: () => text,
            rich: {
              ...gaugeReadoutStyles(fontSize.value, textColor),
              unit: {
                fontSize: Math.max(13, Math.round(containerSize * 0.0475)),
                fontWeight: 700,
                color: display.color,
                lineHeight: Math.max(21, Math.round(containerSize * 0.0675)),
                fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif',
              },
            },
            offsetCenter: ['0%', '-3%'],
          },
          data: gaugeData(display),
        }
      ],
      graphic: graphicElements
    };
  }, [
    axisLabelColor,
    axisLineColor,
    containerSize,
    getGaugeDisplayState,
    fontSize.axisLabel,
    fontSize.name,
    fontSize.value,
    gaugeWidth,
    selectedGauge,
    textColor,
  ]);

  useEffect(() => {
    if (!live.subscribe) return undefined;
    // React supplies a complete option on mount and layout changes. Only
    // patch a live instance after its first full update for this subscription.
    let last: { value: number; description: string; instance: ReturnType<ReactECharts['getEchartsInstance']> } | undefined;
    return live.subscribe(({ latestSample }) => {
      live.values.current = {
        windSpeed: latestSample.windSpeed,
        temperature: Number.isFinite(latestSample.temperature) ? latestSample.temperature : null,
        soundSpeed: Number.isFinite(latestSample.soundSpeed) ? latestSample.soundSpeed : null,
      };
      const selectedValue = selectedGauge === 'windSpeed'
        ? latestSample.windSpeed
        : selectedGauge === 'temperature'
          ? latestSample.temperature
          : latestSample.soundSpeed;
      const instance = chartRef.current?.getEchartsInstance();
      if (!instance || instance.isDisposed()) return;
      const current = last?.instance === instance ? last : undefined;
      if (current && Object.is(current.value, selectedValue)) return;
      const display = getGaugeDisplayState();
      const description = display.ariaDescription;
      if (!current) {
        instance.setOption(getGaugeOption(), false, false);
      } else {
        // Preserve sub-digit motion of the arc, including changes that
        // do not affect either the readout or the accessibility label.
        const data = gaugeData(display);
        if (current.description === description) {
          instance.setOption({ series: [{ data }] }, false, false);
        } else {
          const text = gaugeText(display);
          instance.setOption({
            aria: { label: { description } },
            series: [{ data, detail: { formatter: () => text } }],
          }, false, false);
        }
      }
      last = { value: selectedValue, description, instance };
    });
  }, [getGaugeDisplayState, getGaugeOption, selectedGauge, live]);

  // オプションをメモ化
  const gaugeOption = useMemo(getGaugeOption, [getGaugeOption]);

  return (
    <ReactECharts
      ref={chartRef}
      option={gaugeOption}
      style={{ height: '100%', width: '100%', pointerEvents: 'none' }}
      notMerge={false}
      lazyUpdate={false}
      opts={{ renderer: 'svg' }}
    />
  );
});

export default GaugeChart;
