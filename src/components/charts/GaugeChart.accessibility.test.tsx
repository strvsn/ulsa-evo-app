import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GaugeChart from './GaugeChart';

const echartsMock = vi.hoisted(() => ({
  options: [] as unknown[],
}));

vi.mock('echarts-for-react', async () => {
  const React = await import('react');

  return {
    default: React.forwardRef<HTMLDivElement, { option?: unknown }>((props, ref) => {
      echartsMock.options.push(props.option);
      return <div ref={ref} data-testid="gauge-chart" />;
    }),
  };
});

type GaugeOption = {
  aria?: {
    enabled?: boolean;
    decal?: { show?: boolean };
    label?: {
      enabled?: boolean;
      description?: string;
    };
  };
};

const latestOption = (): GaugeOption => echartsMock.options.at(-1) as GaugeOption;

const renderGauge = (props: Partial<React.ComponentProps<typeof GaugeChart>> = {}) => render(
  <GaugeChart
    selectedGauge="windSpeed"
    windSpeed={1.234}
    windSpeedUnit="m/s"
    temperature={24.5}
    soundSpeed={344.2}
    {...props}
  />
);

describe('GaugeChart accessibility description', () => {
  beforeEach(() => {
    echartsMock.options.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('enables ECharts aria and describes the displayed value with its unit', () => {
    renderGauge();

    expect(latestOption().aria).toEqual({
      enabled: true,
      decal: { show: false },
      label: {
        enabled: true,
        description: '風速ゲージ。現在値は1.23 m/sです。',
      },
    });
  });

  it('refreshes the gauge when only a direct sample changes', () => {
    const { rerender } = renderGauge();
    rerender(<GaugeChart selectedGauge="windSpeed" windSpeed={8.88} windSpeedUnit="m/s"
      temperature={24.5} soundSpeed={344.2} />);
    expect(latestOption().aria?.label?.description).toContain('8.88 m/s');
  });

  it('uses the converted display value and selected wind-speed unit', () => {
    renderGauge({ windSpeedUnit: 'cm/s' });

    expect(latestOption().aria?.label?.description)
      .toBe('風速ゲージ。現在値は123 cm/sです。');
  });

  it('uses the same hundredth of a m/s before conversion as the cards', () => {
    renderGauge({ windSpeed: 1.234, windSpeedUnit: 'km/h' });
    expect(latestOption().aria?.label?.description).toContain('4.43 km/h');
  });

  it('describes temperature with the temperature unit', () => {
    renderGauge({ selectedGauge: 'temperature' });

    expect(latestOption().aria?.label?.description)
      .toBe('音仮温度ゲージ。現在値は24.5 °Cです。');
  });

  it('announces no data without inventing a value', () => {
    renderGauge({ selectedGauge: 'soundSpeed', soundSpeed: null });

    expect(latestOption().aria?.label?.description)
      .toBe('音速ゲージ。表示できるデータはありません。');
  });
});

describe('gauge readout positions', () => {
  afterEach(cleanup);
  it.each([
    ['windSpeed', 'm/s', 1.11, 8.88],
    ['windSpeed', 'm/s', 9.99, 10],
    ['windSpeed', 'km/h', 27.77, 27.78],
    ['windSpeed', 'cm/s', 0.09, 1],
    ['temperature', 'm/s', -1.1, 11.8],
    ['soundSpeed', 'm/s', 331.1, 348.8],
  ] as const)('centers visible fixed-width digits for %s in %s', (selectedGauge, windSpeedUnit, a, b) => {
    const position = (value: number) => {
      const view = renderGauge({ selectedGauge, windSpeedUnit, windSpeed: value, temperature: value, soundSpeed: value });
      const { series } = echartsMock.options.at(-1) as {
        series: { detail: { formatter: () => string; rich: Record<string, { width: number }> } }[];
      };
      const { formatter, rich } = series[0].detail;
      const cells = [...formatter().split('\n')[0].matchAll(/\{(digit|point)\|(.?)\}/g)];
      const glyphs = cells.map(cell => cell[2]).join('');
      expect(glyphs).toMatch(/^-?\d+(\.\d+)?$/);
      expect(latestOption().aria?.label?.description).toContain(glyphs + ' ');
      expect(rich.point.width).toBeLessThan(rich.digit.width);
      view.unmount();
      return rich.digit.width;
    };
    expect(position(a)).toEqual(position(b));
  });
});
