import { createRef } from 'react';
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GaugeSlide from './GaugeSlide';
import { LinkHealth } from '../../hooks/ble/linkHealth';
import type { DisplaySampleListener } from '../../hooks/ble/types';
import { createEmptySensorData } from '../../services/ble/sensorDataDefaults';
import type { GaugeChartRef } from '../charts';
import { DEFAULT_ULSA_THEME_INDEX } from '../../constants/themes';

const renderPerfStats = vi.hoisted(() => ({
  recordPerfEvent: vi.fn(),
}));

const resizeObserverStats = vi.hoisted(() => ({
  callback: undefined as ResizeObserverCallback | undefined,
  disconnect: vi.fn(),
  observe: vi.fn(),
}));

vi.mock('../../utils/renderPerfDiagnostics', () => ({
  recordPerfEvent: renderPerfStats.recordPerfEvent,
}));

vi.mock('../charts/GaugeChart', async () => {
  const React = await import('react');

  return {
    default: React.forwardRef((props: {
      selectedGauge: 'windSpeed' | 'temperature' | 'soundSpeed';
      windSpeed: number | null;
      soundSpeed: number | null;
      temperature: number | null;
      subscribeDisplaySamples?: unknown;
    }, ref) => {
      React.useImperativeHandle(ref, () => ({
        resize: vi.fn(),
        dispose: vi.fn(),
      }));
      return <div data-testid="gauge-chart" data-selected-gauge={props.selectedGauge}
        data-live={!!props.subscribeDisplaySamples} data-value={props[props.selectedGauge] ?? '--'} />;
    }),
  };
});

const createGaugeSlideProps = (overrides: Partial<ComponentProps<typeof GaugeSlide>> = {}) => ({
  isActive: true,
  selectedGauge: 'windSpeed' as const,
  onGaugeChange: vi.fn(),
  windSpeed: 1.23,
  windSpeedUnit: 'm/s' as const,
  temperature: 24.5,
  soundSpeed: 343.2,
  windDirectionContinuous: 45,
  onUnitCycle: vi.fn(),
  gaugeChartRef: createRef<GaugeChartRef>(),
  themeIndex: DEFAULT_ULSA_THEME_INDEX,
  windSpeedMax: 5,
  temperatureMax: 45,
  soundSpeedMax: 380,
  onMaxChange: vi.fn(),
  ...overrides,
});

const renderGaugeSlide = (options: { isActive: boolean }) => render(
  <GaugeSlide
    {...createGaugeSlideProps({ isActive: options.isActive })}
  />
);

const renderGaugeSlideWithProps = (props: ComponentProps<typeof GaugeSlide>) => render(
  <GaugeSlide
    {...props}
  />
);

let gaugeRectHeight = 400;
let gaugeRectWidth = 400;

describe('GaugeSlide', () => {
  beforeEach(() => {
    gaugeRectHeight = 400;
    gaugeRectWidth = 400;
    renderPerfStats.recordPerfEvent.mockClear();
    resizeObserverStats.callback = undefined;
    resizeObserverStats.disconnect.mockClear();
    resizeObserverStats.observe.mockClear();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resizeObserverStats.callback = callback;
      }

      observe = resizeObserverStats.observe;
      disconnect = resizeObserverStats.disconnect;
      unobserve = vi.fn();
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      x: 0,
      y: 0,
      width: gaugeRectWidth,
      height: gaugeRectHeight,
      top: 0,
      right: gaugeRectWidth,
      bottom: gaugeRectHeight,
      left: 0,
      toJSON: () => ({}),
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('hides only the direction dot after 3000 ms and resumes at unchanged speed across north', async () => {
    let receive!: DisplaySampleListener;
    const props = createGaugeSlideProps({
      windDirectionContinuous: 359,
      subscribeDisplaySamples: listener => { receive = listener; return vi.fn(); },
    });
    const { container } = renderGaugeSlideWithProps(props);
    await screen.findByTestId('gauge-chart');
    const dot = container.querySelector<HTMLElement>('.gauge-container-main > div[style*="rotate"]')!;
    const renders = renderPerfStats.recordPerfEvent.mock.calls.length;
    const health = new LinkHealth();
    health.begin();
    const latestSnapshot = { ...createEmptySensorData(), windDirection: 359, windSpeed: 0.5 };
    const send = (field: 'windSpeed' | 'windDirection', offset: number) => {
      const receivedAt = health.since + offset;
      health.receive(field, receivedAt);
      const latestSample = health.currentSample({ changedField: field, latestSnapshot, receivedAt });
      receive({ latestSample, standardFieldReceivedAt: { ...health.fields }, lastStandardReceivedAt: receivedAt });
    };
    send('windDirection', 0);
    send('windSpeed', 3_000);
    expect(dot.style.opacity).toBe('1');
    expect(dot.style.transform).toContain('rotate(359deg)');
    send('windSpeed', 3_001);
    expect.soft(dot.style.opacity).toBe('0');
    expect.soft(dot.style.transform).not.toContain('NaN');
    send('windSpeed', 3_101);
    expect.soft(dot.style.opacity).toBe('0');
    latestSnapshot.windDirection = 1;
    send('windDirection', 3_105);
    expect(dot.style.opacity).toBe('1');
    expect.soft(dot.style.transform).toContain('rotate(361deg)');
    send('windSpeed', 6_106);
    expect.soft(dot.style.opacity).toBe('0');
    send('windDirection', 6_107);
    expect(dot.style.opacity).toBe('1');
    expect.soft(dot.style.transform).toContain('rotate(361deg)');
    latestSnapshot.windSpeed = 0.49;
    send('windSpeed', 6_108);
    expect(dot.style.opacity).toBe('0');
    expect(renderPerfStats.recordPerfEvent.mock.calls.length).toBe(renders);
  });

  it('waits for valid data after a remount and never uses a non-finite initial angle', async () => {
    let receive!: DisplaySampleListener;
    const props = createGaugeSlideProps({
      windDirectionContinuous: Number.NaN,
      subscribeDisplaySamples: listener => { receive = listener; return vi.fn(); },
    });
    const view = renderGaugeSlideWithProps(props);
    await screen.findByTestId('gauge-chart');
    const dot = () => view.container.querySelector<HTMLElement>('.gauge-container-main > div[style*="rotate"]')!;
    expect.soft(dot().style.opacity).toBe('0');
    const send = (windDirection: number, windSpeed = 1) => receive({
      latestSample: { ...createEmptySensorData(), windDirection, windSpeed },
      standardFieldReceivedAt: {}, lastStandardReceivedAt: null,
    });
    send(Infinity);
    expect.soft(dot().style.opacity).toBe('0');
    send(35);
    expect.soft(dot().style.transform).toContain('rotate(35deg)');
    expect(dot().style.opacity).toBe('1');
    send(35, Number.NaN);
    expect(dot().style.opacity).toBe('0');
    send(35);
    expect(dot().style.opacity).toBe('1');
    view.rerender(<GaugeSlide {...props} selectedGauge="soundSpeed" />);
    view.rerender(<GaugeSlide {...props} />);
    expect.soft(dot().style.opacity).toBe('0');
    send(35);
    expect(dot().style.opacity).toBe('1');
    expect.soft(dot().style.transform).toContain('rotate(35deg)');
  });

  it('clears the live dot and gauge data on disconnect until a new frame arrives', async () => {
    let receive!: DisplaySampleListener;
    const unsubscribe = vi.fn();
    const props = createGaugeSlideProps({
      subscribeDisplaySamples: listener => { receive = listener; return unsubscribe; },
    });
    const view = renderGaugeSlideWithProps(props);
    const chart = await screen.findByTestId('gauge-chart');
    const dot = () => view.container.querySelector<HTMLElement>('.gauge-container-main > div[style*="rotate"]')!;
    const frame = {
      latestSample: { ...createEmptySensorData(), windDirection: 77, windSpeed: 1.23 },
      standardFieldReceivedAt: {}, lastStandardReceivedAt: null,
    };
    receive(frame);
    expect(dot().style.opacity).toBe('1');
    view.rerender(<GaugeSlide {...props} hasLiveData={false} />);
    expect.soft(dot().style.opacity).toBe('0');
    expect.soft(unsubscribe).toHaveBeenCalledOnce();
    expect.soft(chart.getAttribute('data-live')).toBe('false');
    expect.soft(chart.getAttribute('data-value')).toBe('--');
    for (const selectedGauge of ['soundSpeed', 'temperature'] as const) {
      view.rerender(<GaugeSlide {...props} hasLiveData={false} selectedGauge={selectedGauge} />);
      expect.soft(chart.getAttribute('data-value')).toBe('--');
    }
    view.rerender(<GaugeSlide {...props} hasLiveData />);
    expect.soft(dot().style.opacity).toBe('0');
    receive(frame);
    expect(dot().style.opacity).toBe('1');
    expect(dot().style.transform).toContain('rotate(77deg)');
  });

  it('keeps controls visible but skips GaugeChart while inactive', () => {
    const { container } = renderGaugeSlide({ isActive: false });

    expect(screen.queryByTestId('gauge-chart')).not.toBeInTheDocument();
    const unitButton = container.querySelector<HTMLButtonElement>('.unit-switch-button');
    const rangeButton = container.querySelector<HTMLButtonElement>('.max-value-button');
    const controlBar = container.querySelector<HTMLDivElement>('.gauge-control-bar');

    expect(container.querySelector('.max-value-button')).toHaveTextContent('5');
    expect(screen.getByText('音仮温度')).toBeInTheDocument();
    expect(container.querySelector('.unit-switch-button')).toHaveTextContent('m/s');
    expect(rangeButton).toHaveTextContent('表示範囲0–5 m/s');
    expect(unitButton).toHaveTextContent('単位m/s');
    expect(controlBar).toContainElement(unitButton);
    expect(controlBar).toContainElement(rangeButton);
    expect(container.querySelector('.gauge-container-main')).not.toContainElement(unitButton);
  });

  it.each([
    ['windSpeed', 'm/s', 0, [0.3, 5, 10, 25], ['0.3', '5', '10', '25']],
    ['windSpeed', 'km/h', 0, [0.3, 5, 10, 25], ['1.08', '18', '36', '90']],
    ['windSpeed', 'cm/s', 0, [0.3, 5, 10, 25], ['30', '500', '1000', '2500']],
    ['temperature', '°C', 20, [35, 45, 60], ['35', '45', '60']],
    ['soundSpeed', 'm/s', 330, [360, 380, 400], ['360', '380', '400']],
  ] as const)('matches the chart scale and cycles every %s range in %s', (gauge, unit, min, steps, labels) => {
    const props = createGaugeSlideProps({
      isActive: false, selectedGauge: gauge, windSpeedUnit: unit === '°C' ? 'm/s' : unit,
    });
    const view = renderGaugeSlideWithProps(props);
    steps.forEach((step, index) => {
      view.rerender(<GaugeSlide {...props} {...{ [gauge + 'Max']: step }} />);
      const range = screen.getByRole('button', {
        name: `表示範囲を変更。現在 ${min} から ${labels[index]} ${unit}`,
      });
      expect(range.querySelector('strong')?.textContent).toBe(`${min}–${labels[index]} ${unit}`);
      fireEvent.click(range);
      expect(props.onMaxChange).toHaveBeenLastCalledWith(gauge, steps[(index + 1) % steps.length]);
    });
  });

  it('cycles the wind-speed display range from 10 to 25 m/s', async () => {
    const onMaxChange = vi.fn();
    const { container } = renderGaugeSlideWithProps(createGaugeSlideProps({
      windSpeedMax: 10,
      onMaxChange,
    }));

    await screen.findByTestId('gauge-chart');
    fireEvent.click(container.querySelector<HTMLButtonElement>('.max-value-button')!);

    expect(onMaxChange).toHaveBeenCalledWith('windSpeed', 25);
  });

  it('renders GaugeChart when active and sized', async () => {
    renderGaugeSlide({ isActive: true });

    expect(await screen.findByTestId('gauge-chart')).toHaveAttribute('data-selected-gauge', 'windSpeed');
  });

  it('observes gauge container size only while active', () => {
    const stableProps = createGaugeSlideProps({ isActive: false });
    const { rerender } = renderGaugeSlideWithProps(stableProps);

    expect(resizeObserverStats.observe).not.toHaveBeenCalled();

    rerender(<GaugeSlide {...stableProps} isActive />);

    expect(resizeObserverStats.observe).toHaveBeenCalledTimes(1);

    rerender(<GaugeSlide {...stableProps} isActive={false} />);

    expect(resizeObserverStats.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps unchanged active resize measurements from rerendering', async () => {
    renderGaugeSlide({ isActive: true });

    expect(await screen.findByTestId('gauge-chart')).toHaveAttribute('data-selected-gauge', 'windSpeed');
    const renderCountAfterInitialLayout = renderPerfStats.recordPerfEvent.mock.calls.length;

    act(() => {
      resizeObserverStats.callback?.([], {} as ResizeObserver);
    });

    expect(renderPerfStats.recordPerfEvent).toHaveBeenCalledTimes(renderCountAfterInitialLayout);

    gaugeRectWidth = 420;
    gaugeRectHeight = 420;
    act(() => {
      resizeObserverStats.callback?.([], {} as ResizeObserver);
    });

    expect(renderPerfStats.recordPerfEvent.mock.calls.length).toBeGreaterThan(renderCountAfterInitialLayout);
  });

  it('memoizes unchanged active props but rerenders when a visible gauge value changes', async () => {
    const stableProps = createGaugeSlideProps({ isActive: true });
    const { rerender } = renderGaugeSlideWithProps(stableProps);

    expect(await screen.findByTestId('gauge-chart')).toHaveAttribute('data-selected-gauge', 'windSpeed');
    const renderCountAfterInitialLayout = renderPerfStats.recordPerfEvent.mock.calls.length;

    rerender(<GaugeSlide {...stableProps} />);

    expect(renderPerfStats.recordPerfEvent).toHaveBeenCalledTimes(renderCountAfterInitialLayout);

    rerender(<GaugeSlide {...stableProps} windSpeed={2.34} />);

    expect(renderPerfStats.recordPerfEvent.mock.calls.length).toBeGreaterThan(renderCountAfterInitialLayout);
  });

  it('memoizes inactive live value changes but rerenders when activated', async () => {
    const stableProps = createGaugeSlideProps({ isActive: false });
    const { rerender } = renderGaugeSlideWithProps(stableProps);

    expect(renderPerfStats.recordPerfEvent).toHaveBeenCalledWith('GaugeSlide.render');
    const renderCountAfterInitialLayout = renderPerfStats.recordPerfEvent.mock.calls.length;

    rerender(
      <GaugeSlide
        {...stableProps}
        windSpeed={9.87}
        temperature={31.2}
        soundSpeed={350.1}
        windDirectionContinuous={180}
      />
    );

    expect(renderPerfStats.recordPerfEvent).toHaveBeenCalledTimes(renderCountAfterInitialLayout);
    expect(screen.queryByTestId('gauge-chart')).not.toBeInTheDocument();

    rerender(
      <GaugeSlide
        {...stableProps}
        isActive
        windSpeed={9.87}
        temperature={31.2}
        soundSpeed={350.1}
        windDirectionContinuous={180}
      />
    );

    expect(renderPerfStats.recordPerfEvent.mock.calls.length).toBeGreaterThan(renderCountAfterInitialLayout);
    expect(await screen.findByTestId('gauge-chart')).toHaveAttribute('data-selected-gauge', 'windSpeed');
  });
});
