import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import { Maximize2, Minimize2 } from 'lucide-react';
import { CHART_CONFIGS, TIME_SCALE_MS, BASE_GRID_OPTION, formatYAxisTitle } from '../charts/lineChartConfig';
import { formatXAxisTimestampMs } from '../charts/lineChartAxis';
import { convertWindSpeed, type WindSpeedUnit } from '../../utils/windSpeedConverter';
import type { ReviewRange } from '../../services/browserLog/review';
import { Numeric } from '../controls/FlipInput';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserLogSessionSummary } from '../../services/browserLog';
import { reviewSession, saveSessionNote } from '../../services/browserLog/review';
import { formatLiveSpeed, readWindSpeedUnitPreference } from '../../utils/windSpeedConverter';
import { NativeControlButton as Button } from '../controls';

const time = (at?: number) => at === undefined ? '未確認' : new Date(at).toLocaleString('ja-JP', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
});
type Review = Awaited<ReturnType<typeof reviewSession>>;
type Props = { session: BrowserLogSessionSummary; close: () => void; prepare: (info: true | { title: string; memo: string }) => void };

export function LogReview({ session, close, prepare }: Props) {
  const [initial] = useState(session);
  const [unit] = useState(readWindSpeedUnitPreference);
  const [data, setData] = useState<Review>();
  const [query, setQuery] = useState<{ threshold?: number; range?: ReviewRange }>({});
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [threshold, setThreshold] = useState('');
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const [notice, setNotice] = useState('');
  const [withNote, setWithNote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const full = useRef<{ start: number; end: number } | null>(null);
  const speed = (value: number | null) => value === null ? '—' : formatLiveSpeed(value, unit) + ' ' + unit;
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setWithNote(false);

    setNotice('');
    reviewSession(initial, controller.signal, query.threshold, query.range).then(result => {
      if (controller.signal.aborted) return;
      if (!full.current) {
        full.current = { start: result.start, end: result.end };
        setTitle(result.note?.title ?? '');
        setMemo(result.note?.memo ?? '');
      }
      setFrom(String((result.start-full.current.start)/1000));
      setTo(String((result.end-full.current.start)/1000));
      setData(result);
    }).catch(error => {
      if (!controller.signal.aborted) {
        setData(undefined);
        setNotice(error instanceof Error ? error.message : '記録を読み込めませんでした。');
      }
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [initial, query]);

  return <div ref={panel} tabIndex={-1} className="saved-log-review" aria-busy={busy}>
    <div className="log-review-header">
      <strong>保存ログ</strong>
      <Button className="ble-settings-action-button outline" controlSize="C36" onClick={close}>閉じる</Button>
    </div>
    <small>{time(initial.startedAt)} 開始</small>
    {busy && !data && <p role="status">記録を読み込み中…</p>}
    {notice && <p role="status">{notice}</p>}
    {data && full.current && <>
      <div className="log-review-stats">
        <div>平均<strong>{speed(data.average)}</strong></div>
        <div>最大<strong>{speed(data.max)}</strong></div>
      </div>
      <ChartPanel data={data} unit={unit} full={full.current} fullRows={initial.rowCount} busy={busy}
        move={range => { setThreshold(''); setQuery({ range }); }} />
      <small>{data.rows}行（無効 {data.rows - data.count}）</small>
      {data.count > 0 && <small>青線は時間帯ごとの平均、縦線は最小〜最大です。タップで値を確認できます。</small>}
      <p className="ble-settings-note">{data.gapCount > 0 && '橙線は中断前の最終保存位置です。'}保存間隔 {data.interval ? data.interval + ' ms' : '不明'}。保存値だけを集計します。記録間の変化は分かりません。</p>
      <details>
        <summary>記録全体 {data.legacy ? '中断履歴なし' : '受信中断 ' + data.gapCount + '回'} {
          ({ manual: '手動停止', switch: '本体切替', capacity: '保存容量で停止' } as Record<string, string>)[data.stop ?? ''] ?? '終了状況不明'}</summary>
        {data.gaps.map((gap, index) => <p key={index}>{gap.cause === 'disconnect' ? '切断' : '受信停止'}を検出 {time(gap.detected)}<br/>
          最終保存 {time(gap.from)} ／ 再開後の保存 {time(gap.resume)}</p>)}
        {data.gapCount > 50 && <p>先頭50件を表示</p>}
        <p>カードの記録結果は本体で別途確認してください。</p>
      </details>
      <form onSubmit={event => {
        event.preventDefault();
        if (busy) return;
        const duration=(full.current!.end-full.current!.start)/1000;
        if ([from,to,threshold].some((v,i)=>!(i===2 && v==='') &&
          (!v || !Number.isFinite(+v) || +v<0 || (i<2 && +v>duration) || Math.abs(+v*1000-Math.round(+v*1000))>1e-7)))
          return setNotice('区間と風速の入力値を確認してください。');
        const start = full.current!.start + Math.round(Number(from) * 1000);
        const end = full.current!.start + Math.round(Number(to) * 1000);
        if (end < start) return setNotice('終了を開始以降にしてください。');
        const range = query.range?.firstRow !== undefined && start === data.start && end === data.end
          ? query.range : { start, end };
        setQuery({ range, threshold: threshold === '' ? undefined : Number(threshold) });
      }}>
        <strong>区間を指定</strong>
        <label>開始から（秒）<Numeric label="開始から（秒）" name="from" min={0} step={.001}
          max={(full.current.end-full.current.start)/1000} value={from} change={setFrom}/></label>
        <label>終了まで（開始からの秒数）<Numeric label="終了まで（開始からの秒数）" name="to" min={0} step={.001}
          max={(full.current.end-full.current.start)/1000} value={to} change={setTo}/></label>
        <label>超過を調べる風速（m/s・任意）<Numeric label="超過を調べる風速（m/s・任意）" optional min={0} step={.001}
          value={threshold} change={setThreshold}/></label>
        <Button className="ble-settings-action-button outline" disabled={busy} onClick={event => event.currentTarget.form?.requestSubmit()} controlSize="M44" controlVariant="secondary">区間を集計</Button>
        <Button className="ble-settings-action-button outline" disabled={busy} controlSize="M44" controlVariant="secondary" onClick={() => { setThreshold(''); setQuery({}); }}>全体に戻る</Button>
      </form>
      {data.threshold !== undefined && <>
        <p>{data.threshold} m/s超 {data.peakCount}区間{data.peakCount > 50 && '（先頭50件）'}</p>
        {data.peaks.map((p, i) => <Button className="ble-settings-action-button outline log-review-peak" disabled={busy} key={i} controlSize="M44" controlVariant="secondary"
          onClick={() => { setThreshold('');
            setQuery({ range: p });
            panel.current?.focus();
            panel.current?.scrollIntoView({ block: 'start' }); }}>
          {i + 1}. {time(p.start)} 〜 {time(p.end)} 最大 {speed(p.max)}</Button>)}
      </>}
      <details><summary>記録名とメモ{title && ' ' + title}</summary>
        <label>記録名<input maxLength={64} value={title} onChange={e => { setWithNote(false); setTitle(e.target.value); }} /></label>
        <label>メモ<textarea maxLength={500} value={memo} onChange={e => { setWithNote(false); setMemo(e.target.value); }} /></label>
        <Button className="ble-settings-action-button outline" disabled={busy || saving} controlSize="M44" onClick={async () => {
          setSaving(true);
          try { await saveSessionNote(initial, title, memo); setNotice('記録名とメモを保存しました。'); }
          catch { setNotice('保存できません。ほかの記録を止めて再試行してください。'); }
          finally { setSaving(false); }
        }}>端末に保存</Button>
      </details>
      <p className="ble-settings-note">CSVは本体基準・m/sです。記録条件を付けるとZIPに session.json が入ります。</p>
      {(title || memo) && <details onToggle={event => { if (!event.currentTarget.open) setWithNote(false); }}>
        <summary>記録名とメモの同梱を確認</summary>
        <p style={{ whiteSpace: 'pre-wrap' }}>{title}<br/>{memo}</p>
        <label><input type="checkbox" checked={withNote} onChange={e => setWithNote(e.target.checked)} />
          この内容を各分割ZIPに含める</label>
      </details>}
      <Button className="ble-settings-action-button outline" disabled={busy} controlSize="M44" controlVariant="secondary" onClick={() => prepare(withNote ? { title, memo } : true)}>{withNote ? '記録条件・メモ付きZIPを準備' : '記録条件付きZIPを準備'}</Button>
    </>}
  </div>;
}

type WindowRange = { start: number; end: number };
type Sample = NonNullable<Review['bars'][number]>;
const options = { renderer: 'svg' as const };
const clock = (at: number) => formatXAxisTimestampMs(at) + '.' + String(at % 1000).padStart(3, '0');

function SavedSpeedChart({ data, unit, fixed }: { data: Review; unit: WindSpeedUnit; fixed: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState('#58717d');
  const [cursor, setCursor] = useState<number>();
  const samples = useMemo(() => data.bars.filter((b): b is Sample => !!b), [data]);
  useEffect(() => {
    if (host.current) setInk(getComputedStyle(host.current).color);
    setCursor(undefined);
  }, [data]);
  const description = useCallback((b: Sample) => {
    const stamp = clock(b.start) + (b.start === b.end ? '' : ' – ' + clock(b.end));
    const speed = (n: number) => formatLiveSpeed(n, unit) + ' ' + unit;
    return stamp + '\n' + (b.count === 1 ? '風速 ' + speed(b.max) :
      '平均 ' + speed(b.sum / b.count) + '\n最小 ' + speed(b.min) + '\n最大 ' + speed(b.max) + '（' + b.count + '件）');
  }, [unit]);
  const option = useMemo((): EChartsOption => {
    const color = CHART_CONFIGS.windSpeed.color;
    const convert = (n: number) => convertWindSpeed(n, unit);
    const points: (number | null)[][] = [];
    const spans: (number | null)[][] = [];
    const byTime = new Map<number, Sample>();
    let previous: Sample | undefined;
    for (const b of samples) {
      const x = (b.start + b.end) / 2;
      byTime.set(x, b);
      if (previous && (previous.lastRun !== b.firstRun || b.firstRun !== b.lastRun ||
          previous.firstRun !== previous.lastRun)) points.push([(previous.end + b.start) / 2, null]);
      points.push([x, convert(b.sum / b.count)]);
      if (b.min !== b.max) spans.push([x, convert(b.min)], [x, convert(b.max)], [x, null]);
      previous = b;
    }
    const marks = data.gaps.flatMap(g => g.from !== undefined && g.from >= data.start && g.from <= data.end
      ? [{ xAxis: g.from }] : []);
    const zeroSpan = data.start === data.end;
    return {
      animation: false,
      grid: { ...BASE_GRID_OPTION, left: 5, right: 14, bottom: 6, top: 36 },
      tooltip: {
        trigger: 'axis', confine: true, renderMode: 'richText',
        backgroundColor: '#102632', textStyle: { color: '#fff', fontSize: 12 },
        axisPointer: { type: 'line', snap: true },
        formatter: params => {
          const point = Array.isArray(params) ? params[0] : params;
          const b = Array.isArray(point?.value) && byTime.get(Number(point.value[0]));
          return b ? description(b) : '';
        },
      },
      xAxis: {
        type: 'value', min: data.start - (zeroSpan ? 1 : 0), max: data.end + (zeroSpan ? 1 : 0),
        splitNumber: 3, minInterval: 1, axisLine: { lineStyle: { color: ink } },
        splitLine: { show: false }, axisLabel: {
          fontSize: 10, color: ink, hideOverlap: true, showMinLabel: false, showMaxLabel: false,
          formatter: (v: number) => zeroSpan ? (v === data.start ? clock(v) : '') :
            data.end - data.start < 5000 ? clock(v) : formatXAxisTimestampMs(v),
        },
      },
      yAxis: {
        type: 'value', min: 0, splitNumber: 4, name: formatYAxisTitle('風速', unit),
        nameLocation: 'end', nameTextStyle: { align: 'left', color: ink, fontWeight: 600 },
        max: fixed ? convert(Math.max(CHART_CONFIGS.windSpeed.fixedMax, data.max ?? 0)) :
          data.max ? undefined : convert(1),
        axisLabel: { color: ink, fontSize: 11 }, splitLine: { lineStyle: { color: ink, opacity: 0.16 } },
      },
      series: [
        { type: 'line', name: '風速', data: points, color, connectNulls: false,
          symbol: 'circle', symbolSize: samples.length < 30 ? 6 : 2, showSymbol: true,
          lineStyle: { width: 2 }, emphasis: { scale: 2 },
          markLine: { symbol: 'none', silent: true, label: { show: false },
            lineStyle: { color: '#f28a39', width: 2 }, data: marks } },
        { type: 'line', data: spans, silent: true, showSymbol: false, connectNulls: false,
          tooltip: { show: false }, lineStyle: { color, width: 2, opacity: 0.55 } },
      ],
    };
  }, [data, description, fixed, ink, samples, unit]);
  return <div className="log-speed-plot" ref={host} tabIndex={0} role="group"
    aria-label="保存風速。タップまたは左右キーで値を確認" onBlur={() => setCursor(undefined)}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const forward = event.key === 'ArrowRight';
      setCursor(c => Math.min(samples.length - 1, Math.max(0, (c ?? (forward ? -1 : samples.length)) + (forward ? 1 : -1))));
    }}>
    <ReactECharts option={option} notMerge opts={options} style={{ height: '100%', width: '100%' }} />
    {cursor !== undefined && samples[cursor] && <output aria-live="polite">{description(samples[cursor])}</output>}
  </div>;
}

function ChartPanel({ data, unit, full, busy, move, fullRows }: {
  data: Review; unit: WindSpeedUnit; full: WindowRange; fullRows: number; busy: boolean; move: (range?: WindowRange) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [fixed, setFixed] = useState(false);
  const length = data.end - data.start;
  const windowAt = (start: number, size: number) => {
    const left = Math.max(full.start, Math.min(start, full.end - size));
    move({ start: left, end: Math.min(full.end, left + size) });
  };
  const plot = <>
    <div className="log-review-header">
      <strong>風速</strong>
      <Button className="ble-settings-action-button outline" controlSize="C36" onClick={() => setFixed(!fixed)}
        aria-label="風速の縦軸を固定" aria-pressed={fixed}>{fixed ? '固定' : '自動'}</Button>
      <Button className="ble-settings-action-button outline" controlSize="I44"
        aria-label={expanded ? '全画面を閉じる' : 'グラフを全画面表示'}
        onClick={() => {
          if (expanded) modal.current?.close();
          else { modal.current?.showModal(); setExpanded(true); }
        }}>{expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</Button>
    </div>
    {data.count ? <SavedSpeedChart data={data} unit={unit} fixed={fixed} /> :
      <p role="status">この区間に有効な風速データがありません。</p>}
    <div className="log-review-scales log-review-periods">
      {(['10s','1m','10m'] as const).map(key => <Button key={key} controlSize="C36"
        disabled={busy || TIME_SCALE_MS[key] > full.end - full.start}
        aria-pressed={length === TIME_SCALE_MS[key]} className="ble-settings-action-button outline"
        onClick={() => windowAt(data.start, TIME_SCALE_MS[key])}>{key}</Button>)}
      <Button controlSize="C36" className="ble-settings-action-button outline" disabled={busy}
        aria-pressed={length === full.end - full.start && data.rows === fullRows}
        onClick={() => move()}>全体</Button>
    </div>
    <div className="log-review-scales">
      <Button controlSize="C36" className="ble-settings-action-button outline"
        disabled={busy || !length || data.start <= full.start}
        onClick={() => windowAt(data.start - length, length)}>前へ</Button>
      <Button controlSize="C36" className="ble-settings-action-button outline"
        disabled={busy || !length || data.end >= full.end}
        onClick={() => windowAt(data.end, length)}>次へ</Button>
    </div>
    <small>{time(data.start)} 〜 {time(data.end)}</small>
    {busy && <small role="status">集計中…</small>}
  </>;
  return <>
    {!expanded && <div className="log-speed-card">{plot}</div>}
    <dialog className="log-speed-card" ref={modal} aria-label="保存風速の全画面表示"
      onKeyDown={event => event.stopPropagation()} onClose={() => setExpanded(false)}>
      {expanded && plot}
    </dialog>
  </>;
}
