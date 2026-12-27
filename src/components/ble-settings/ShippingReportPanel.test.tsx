import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import fixture from '../../../contracts/shipping-report-v1.fixture.json';
import { parseShippingReport, shippingReportCrc32 } from '../../services/ble/shippingReportProtocol';
import { ShippingReportPanel } from './ShippingReportPanel';
import { buildShippingReportChartOption } from './ShippingReportChart';

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="report-chart" /> }));
const report = () => parseShippingReport(new DataView(Uint8Array.from(fixture.bytes).buffer));

describe('shipping report presentation', () => {
  it('explains why a read is unavailable in maintenance mode', () => {
    render(<ShippingReportPanel state={{ status: 'maintenance', report: null, message: null }} onLoad={vi.fn()} themeIndex={0} />);
    expect(screen.getByText(/計測モードに戻って/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /読み取る|再試行/ })).toBeNull();
  });
  it('explains confirmed firmware requirements and offers no write or automatic read', () => {
    const load = vi.fn();
    render(<ShippingReportPanel state={{ status: 'idle', report: null, message: null }}
      onLoad={load} themeIndex={7} firmwareRequirement={{
        needsEsp32: true, needsStm32: true, needsEsp32ForStm32Update: true,
      }} />);
    expect(screen.getByRole('status')).toHaveTextContent('出荷成績書の読取りには対応するESP32・STM32ファームウェアが必要です。');
    expect(screen.getByText(/先にSTM32更新機能に対応するESP32/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '本体から読み取る' })).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
  });
  it('never loads on mount, another render, remount or idle waiting; only on an explicit click', () => {
    const load = vi.fn();
    vi.useFakeTimers();
    try {
      const idle = { status: 'idle', report: null, message: null } as const;
      const view = render(<ShippingReportPanel state={idle} onLoad={load} themeIndex={7} />);
      expect(load).not.toHaveBeenCalled();
      view.rerender(<ShippingReportPanel state={idle} onLoad={load} themeIndex={3} />);
      expect(load).not.toHaveBeenCalled();
      view.unmount();
      render(<ShippingReportPanel state={idle} onLoad={load} themeIndex={7} />);
      act(() => vi.advanceTimersByTime(10_000));
      expect(load).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '本体から読み取る' }));
      expect(load).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('disables another read while loading and does not read cached success on remount', () => {
    const load = vi.fn();
    const PendingReport = () => {
      const [status, setStatus] = useState<'idle' | 'loading'>('idle');
      return <ShippingReportPanel state={{ status, report: null, message: null }} themeIndex={7}
        onLoad={() => { load(); setStatus('loading'); }} />;
    };
    const view = render(<PendingReport />);
    const button = screen.getByRole('button', { name: '本体から読み取る' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(load).toHaveBeenCalledOnce();
    view.unmount();
    render(<ShippingReportPanel state={{ status: 'ready', report: report(), message: null }} onLoad={load} themeIndex={7} />);
    expect(screen.queryByRole('button', { name: '本体から読み取る' })).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledOnce();
  });
  it('retries a communication failure only on an explicit click', () => {
    const load = vi.fn();
    const view = render(<ShippingReportPanel state={{ status: 'idle', report: null, message: null }} onLoad={load} themeIndex={7} />);
    view.rerender(<ShippingReportPanel state={{ status: 'communication', report: null, message: '通信失敗' }} onLoad={load} themeIndex={3} />);
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    expect(load).toHaveBeenCalledOnce();
  });
  it('shows stored identity, specification-band points and factory records without live corrections', () => {
    const value = report(); value.points[1] = { ...value.points[1], reference: 5, measured: 5.28, factoryResult: 2 };
    value.points[8] = { ...value.points[8], reference: 30, measured: 30.5 };
    render(<ShippingReportPanel state={{ status: 'ready', report: value, message: null }} onLoad={vi.fn()} themeIndex={7} />);
    expect(screen.getByText('SVN-ULEV-BJ-01')).toBeInTheDocument();
    expect(screen.getByText('010203-040506')).toBeInTheDocument();
    expect(screen.queryByText('製造記録の詳細')).toBeNull();
    fireEvent.click(screen.getByText('風洞検査の設備'));
    expect(screen.getByText('横河電機株式会社 MT210')).toBeVisible();
    expect(screen.getByText('JQA（一般財団法人日本品質保証機構）')).toBeVisible();
    expect(screen.getByTestId('shipping-report-panel').querySelectorAll('details')).toHaveLength(1);
    expect(screen.queryByText(/検査責任者|検査者|河野紘基|Hiroki Kono/)).not.toBeInTheDocument();
    expect(screen.getByText('5.28')).toBeInTheDocument();
    expect(screen.getAllByText('仕様範囲内').length).toBeGreaterThan(0);
    expect(screen.getByText('仕様範囲外・比較対象外')).toBeInTheDocument();
    expect(screen.getByText(/第1測定風速 \/ 0°：工場判定 不合格/)).toBeInTheDocument();
    expect(screen.getByText('検査基準 ≤3.00')).toBeInTheDocument();
    expect(screen.queryByText('検査基準 ±3.00')).not.toBeInTheDocument();
  });
  it('distinguishes stored pass, failure and unknown results', () => {
    const value = report();
    value.initialTests[0].factoryResult = 1;
    value.initialTests[1].factoryResult = 2;
    value.initialTests[2].factoryResult = 0;
    render(<ShippingReportPanel state={{ status: 'ready', report: value, message: null }} onLoad={vi.fn()} themeIndex={7} />);
    expect(screen.getByText('合格')).toHaveAttribute('data-factory-result', '1');
    expect(screen.getByText('不合格')).toHaveAttribute('data-factory-result', '2');
    expect(screen.getByText('記録なし／未判定')).toHaveAttribute('data-factory-result', '0');
    expect(screen.queryByText(/初期風速の許容範囲|PASS|^NG$/)).toBeNull();
  });
  it('shows missing and inconsistent data as such rather than zero or shipment PASS', () => {
    const value = report(); value.points[0] = { ...value.points[0], reference: null, measured: null, factoryResult: 0 };
    value.recordStatus = 2;
    render(<ShippingReportPanel state={{ status: 'inconsistent', report: value, message: null }} onLoad={vi.fn()} themeIndex={7} />);
    expect(screen.getByText(/合格結果として扱わない/)).toBeInTheDocument();
    expect(screen.getAllByText('判定不可（記録不整合）')).toHaveLength(12);
    expect(screen.queryByText('合格')).toBeNull();
    expect(screen.queryByText('完了')).toBeNull();
    expect(screen.queryByText('仕様範囲内')).not.toBeInTheDocument();
    expect(screen.queryByText('出荷合格')).not.toBeInTheDocument();
  });
  it('keeps the known public band but neutralizes all points for an inconsistent record', () => {
    const value = report(); value.recordStatus = 2;
    const series = buildShippingReportChartOption(value, 7).series as Array<{ type: string; data: Array<{ itemStyle: { color: string } }> }>;
    expect(series.map((entry) => entry.type)).toEqual(['custom', 'scatter']);
    expect(series[1].data.every((point) => point.itemStyle.color === '#8b949b')).toBe(true);
  });
  it('describes only the specification band actually drawn', () => {
    const value = report();
    expect(JSON.stringify(buildShippingReportChartOption(value, 7).aria)).toContain('塗りつぶし');
    const unknown = buildShippingReportChartOption({ ...value, modelCode: 0 }, 7);
    expect(JSON.stringify(unknown.aria)).not.toContain('塗りつぶし');
    expect(unknown.series).toHaveLength(1);
  });
  it('creates a static polygon at 0/6/25 and scatter symbols, not connected lines', () => {
    const option = buildShippingReportChartOption(report(), 7);
    expect(option.animation).toBe(false);
    const series = option.series as Array<{ type: string; data: Array<{ symbol: string }>; renderItem?: (_params: unknown, api: { coord: (value: number[]) => number[] }) => { shape: { points: number[][] } } }>;
    expect(series.map((entry) => entry.type)).toEqual(['custom', 'scatter']);
    const polygon = series[0].renderItem!({}, { coord: (value) => value });
    expect(polygon.shape.points).toEqual([[0, .3], [6, .3], [25, 1.25], [25, -1.25], [6, -.3], [0, -.3]]);
    expect(series[1].data.slice(0, 3).map((entry) => entry.symbol)).toEqual(['diamond', 'circle', 'triangle']);
    expect((option.yAxis as { min: number }).min).toBeLessThan(-1.25);
  });
});

it('offers a version check without attempting a read or update', () => {
  const check = vi.fn();
  const load = vi.fn();
  render(<ShippingReportPanel state={{ status: 'unsupported', report: null, message: null }}
    onOpenFirmware={check} onLoad={load} themeIndex={0} />);
  expect(screen.queryByText('仕向地と工場検査の判定')).toBeNull();
  expect(screen.getByTestId('directional-sensitivity-reference')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'FW更新で対応版を確認' }));
  expect(check).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
});

it('withholds the copy for a failed temperature despite a matching serial and passed process', () => {
  const data = new DataView(Uint8Array.from(fixture.bytes).buffer);
  data.setUint8(102, 2);
  data.setUint16(68, 0x35, true);
  data.setUint32(12, shippingReportCrc32(data), true);
  render(<ShippingReportPanel state={{ status: 'ready', report: parseShippingReport(data), message: null }}
    serial="010203040506" onLoad={vi.fn()} themeIndex={7} />);
  expect(screen.queryByText(/正式な証明書では/)).toBeNull();
  expect(screen.queryByText('完了')).toBeNull();
  expect(screen.queryByText('合格')).toBeNull();
});

it('restricts the copy to a verified live serial and never includes manufacturing identifiers', () => {
  const record = { ...report(), productCode: 4, recordStatus: 0, serialNumber: '123456-ABCDEF', cpuId: 'PRIVATE-CPU' };
  const state = { status: 'ready' as const, report: record, message: null };
  const view = (serial: string, route?: string) => <ShippingReportPanel state={state} onLoad={vi.fn()}
    serial={serial} route={route} themeIndex={7} />;
  const { rerender } = render(view('123456ABCDEF', '123456abcdef'));
  expect(screen.getByText('接続中の本体とS/N一致')).toBeInTheDocument();
  expect(screen.getByText(/正式な証明書では/)).not.toHaveTextContent('PRIVATE-CPU');
  for (const serial of ['FFFFFFFFFFFF', '000000000000', '', '123456AAAAAA']) {
    rerender(view(serial));
    expect(screen.queryByText('控えをコピー')).toBeNull();
  }
  rerender(<ShippingReportPanel state={{ ...state, report: { ...record, serialNumber: '123456ABCDEF' } }}
    onLoad={vi.fn()} serial="123456ABCDEF" themeIndex={7} />);
  expect(screen.queryByText('控えをコピー')).toBeNull();
  rerender(view('123456ABCDEF', '123456aaaaaa'));
  expect(screen.queryByText('控えをコピー')).toBeNull();
});

it('opens equipment details on demand without reading or naming the inspector', () => {
  const load = vi.fn();
  render(<ShippingReportPanel state={{ status: 'ready', report: report(), message: null }}
    serial="010203040506" onLoad={load} themeIndex={7} />);
  const summary = screen.getByText('風洞検査の設備');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(summary);
  expect(summary.closest('details')).toHaveAttribute('open');
  expect(screen.queryByText('仕向地')).toBeNull();
  expect(screen.getByText('較正後の平均風速 [m/s]')).toBeVisible();
  expect(screen.getByText(/風洞の気温・湿度・気圧/)).toBeVisible();
  expect(screen.getAllByRole('heading').map(h => h.textContent).slice(-3)).toEqual(['初期較正', '風速検査', '風速感度チャート']);
  expect(screen.queryByText(/検査責任者|検査者/)).toBeNull();
  fireEvent.click(summary);
  expect(summary.closest('details')).not.toHaveAttribute('open');
  expect(load).not.toHaveBeenCalled();
});

it('withholds positive summaries and the copy for a different unit or NFC target', () => {
  const view = (serial: string, route?: string) => <ShippingReportPanel
    state={{ status: 'ready', report: report(), message: null }} serial={serial} route={route}
    onLoad={vi.fn()} themeIndex={7} />;
  const { rerender } = render(view('010203040500'));
  for (const element of [view('010203040500'), view('010203040506', '010203040500'), view('')]) {
    rerender(element);
    expect(screen.queryByText('初期3検査の総合判定')).toBeNull();
    expect(screen.queryByText('控えをコピー')).toBeNull();
  }
});

describe('wind inspection summary', () => {
  const renderReport = (value: ReturnType<typeof report>, serial = '010203040506') =>
    <ShippingReportPanel state={{ status: 'ready', report: value, message: null }}
      serial={serial} themeIndex={7} onLoad={vi.fn()} />;
  const within = () => {
    const value = report();
    value.recordStatus = 0;
    value.points.forEach((point, i) => { point.reference = i; point.measured = i; });
    return value;
  };

  it('uses five integer ticks and expands symmetrically for large deviations', () => {
    const value = within();
    value.points[1].measured = 1.383;
    expect(buildShippingReportChartOption(value, 7).yAxis).toMatchObject({ min: -2, max: 2, interval: 1 });
    value.points[8].measured = 2.75;
    const axis = buildShippingReportChartOption(value, 7).yAxis as { min: number; max: number; interval: number };
    expect(axis.max).toBeGreaterThan(5.25);
    expect(axis.min).toBe(-axis.max);
    expect(axis.interval * 2).toBe(axis.max);
  });

  it('summarizes only verified records and distinguishes missing, excluded and outside points', () => {
    const value = within();
    const success = '9点すべて公表製品仕様の範囲内';
    const view = render(renderReport(value));
    expect(screen.getByText(success)).toBeInTheDocument();
    view.rerender(renderReport(value, '123456ABCDEF'));
    expect(screen.queryByText(success)).toBeNull();
    for (const change of [{ recordStatus: 2 }, { recordStatus: 1 }, { modelCode: 0 }]) {
      view.rerender(renderReport({ ...value, ...change }));
      expect(screen.queryByText(success)).toBeNull();
    }
    value.points[0].measured = null;
    value.points[1].reference = 26;
    view.rerender(renderReport({ ...value }));
    expect(screen.queryByText(success)).toBeNull();
    value.points[2].measured = 2.31;
    view.rerender(renderReport({ ...value }));
    expect(screen.getByText('公表製品仕様の範囲外 1点')).toBeInTheDocument();
    expect(screen.queryByText(success)).toBeNull();
  });
});

it('explains limited Web Bluetooth identity without treating the report as independent proof', () => {
  const value = { ...report(), recordStatus: 0 };
  const panel = (serial?: string, route?: string, webBluetooth = true) =>
    <ShippingReportPanel state={{ status: 'ready', report: value, message: null }} serial={serial}
      webBluetooth={webBluetooth} nfcRoute={!!route} route={route} themeIndex={7} onLoad={vi.fn()} />;
  const view = render(panel());
  expect(screen.getByText('Web版では本体のS/Nを取得できません。本体または箱のS/Nと照合してください。')).toBeInTheDocument();
  expect(screen.queryByText('接続中の本体とS/N一致')).toBeNull();
  expect(screen.queryByText('9点すべて公表製品仕様の範囲内')).toBeNull();
  expect(screen.queryByText('初期3検査の総合判定')).toBeNull();
  view.rerender(panel('123456ABCDEF'));
  expect(screen.getByText(/本体と成績書のS\/Nが異なります/)).toBeInTheDocument();
  view.rerender(panel('010203040506', '123456abcdef'));
  expect(screen.getByText(/NFC指定先と接続中の本体が異なります/)).toBeInTheDocument();
  view.rerender(panel(undefined, undefined, false));
  expect(screen.getByText(/本体と成績書のS\/Nを照合できません/)).toBeInTheDocument();
});
