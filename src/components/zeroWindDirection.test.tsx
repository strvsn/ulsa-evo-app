import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import MetricsGrid from './MetricsGrid';
import type { SensorValues } from '../types/sensor';
import { isZeroWindSpeed } from '../utils/windDirectionDisplay';

const values: SensorValues = {
  windSpeed: 1, windDirection: 42, windDirectionContinuous: 42,
  windSpeedAverage10m: 1, headingSpeed: 0, temperature: 20, soundSpeed: 343,
};
const props = { ...values, windSpeedUnit: 'm/s' as const };

afterEach(cleanup);

describe('zero-wind direction presentation', () => {
  it.each(['m/s', 'cm/s', 'km/h'] as const)('uses received zero speed before conversion to %s', windSpeedUnit => {
    const { container, rerender } = render(<MetricsGrid {...props} windSpeedUnit={windSpeedUnit} />);
    const direction = () => container.querySelector('.wind-direction-card .metric-number');
    expect(direction()).toHaveTextContent('42');
    rerender(<MetricsGrid {...props} windSpeed={0} windSpeedUnit={windSpeedUnit} />);
    expect(direction()).toHaveTextContent('--');
    expect(container.querySelector('.wind-direction-card .metric-unit')).not.toBeVisible();
    expect(container.querySelector('.wind-speed-card .metric-number')).not.toHaveTextContent('--');
    rerender(<MetricsGrid {...props} windSpeed={0.01} windSpeedUnit={windSpeedUnit} />);
    expect(direction()).toHaveTextContent('42');
  });

  it('updates a subscribed direction card when only speed crosses zero', () => {
    let publish: ((next: SensorValues) => void) | undefined;
    const { container } = render(<MetricsGrid {...props}
      getPresentationValues={() => values}
      subscribePresentationValues={listener => { publish = listener; return () => { publish = undefined; }; }}
    />);
    const number = container.querySelector('.wind-direction-card .metric-number');
    act(() => publish?.(values));
    act(() => publish?.({ ...values, windSpeed: 0 }));
    expect(number).toHaveTextContent('--');
    act(() => publish?.({ ...values, windSpeed: 0.01 }));
    expect(number).toHaveTextContent('42');
    expect(values.windDirection).toBe(42);
  });

  it('preserves an independently received direction while speed is still unknown', () => {
    const { container } = render(<MetricsGrid {...props} windSpeed={null} />);
    expect(container.querySelector('.wind-direction-card .metric-number')).toHaveTextContent('42');
  });

  it('separates exact zero from the 0.015 m/s animation hold boundary', () => {
    expect(isZeroWindSpeed(0)).toBe(true);
    expect(isZeroWindSpeed(-0)).toBe(true);
    for (const speed of [0.01, 0.0149, 0.015, 0.0151, 0.02, 0.035, 0.18]) {
      expect(isZeroWindSpeed(speed)).toBe(false);
    }
    expect(isZeroWindSpeed(null)).toBe(false);
    expect(isZeroWindSpeed(Number.NaN)).toBe(false);
  });
});
