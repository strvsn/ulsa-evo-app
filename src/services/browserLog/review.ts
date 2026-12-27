import { BROWSER_LOG_CSV_HEADER, getUtf8ByteLength } from './csv';
import { acquireBrowserLogWriterLock } from './lock';
import { listBrowserLogSegments, putBrowserLogSegment, streamBrowserLogChunks } from './store';
import type { BrowserLogSegmentRecord, BrowserLogSessionSummary } from './types';

export type ReviewRange = { start: number; end: number; firstRow?: number; lastRow?: number };
type Peak = ReviewRange & { max: number };
type Bucket = {
  min: number; max: number; sum: number; count: number;
  start: number; end: number; firstRun: number; lastRun: number;
};
const invalid = () => { throw new Error('保存された行と記録情報が一致しません。元のZIPを確認してください。'); };

const readSegments = async (session: BrowserLogSessionSummary) => {
  const segments = (await listBrowserLogSegments(session.sessionId)).filter(s => s.rowCount);
  if (!session.completed || !segments.length || segments.length !== session.segmentCount ||
    segments.some(s => !s.completed || s.sessionId !== session.sessionId) ||
    segments.reduce((rows, s) => rows + s.rowCount, 0) !== session.rowCount) invalid();
  return segments;
};

export async function saveSessionNote(session: BrowserLogSessionSummary, title: string, memo: string) {
  if (title.length > 64 || memo.length > 500) invalid();
  const lock = await acquireBrowserLogWriterLock();
  try {
    const [first] = await readSegments(session);
    await lock.assertHeld();
    await putBrowserLogSegment({ ...first, note: { title, memo } });
  } finally {
    await lock.release();
  }
}

export async function reviewSession(
  session: BrowserLogSessionSummary, signal: AbortSignal, threshold?: number, range?: ReviewRange,
) {
  const segments = await readSegments(session);
  const first = segments[0];
  const last = segments[segments.length - 1];
  const start = range?.start ?? first.firstRowAt ?? first.startedAt;
  const end = range?.end ?? last.lastRowAt ?? last.endedAt ?? session.lastActivityAt;
  const firstRow = range?.firstRow ?? 1;
  const lastRow = range?.lastRow ?? session.rowCount;
  if (![start, end, firstRow, lastRow].every(Number.isSafeInteger) ||
      firstRow < 1 || firstRow > lastRow || lastRow > session.rowCount) invalid();
  if (start > end || (threshold !== undefined && (!Number.isFinite(threshold) || threshold < 0))) invalid();
  const bars: (Bucket | undefined)[] = Array(320);
  const peaks: Peak[] = [];
  const gaps: { from?: number; detected?: number; resume?: number; cause: BrowserLogSegmentRecord['finish'] }[] = [];
  let gapCount = 0, peakCount = 0, rows = 0, count = 0, sum = 0, max = 0;
  // Row positions are session-wide, including invalid rows and CSV rotations.
  let row = 0, run = 0, batchSize = 0;
  let previous: number | undefined;
  let peak: Peak | undefined;
  for (const [index, segment] of segments.entries()) {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    let chunks = 0, bytes = 0, records = 0;
    let firstAt: number | undefined;
    const interval = segment.intervalMs;
    if (segments[index - 1]?.finish !== 'rotate' || segments[index - 1]?.intervalMs !== interval) {
      peak = undefined;
      batchSize = 0;
      run++;
    }
    await streamBrowserLogChunks(segment.id, chunk => {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (chunk.sessionId !== session.sessionId || chunk.segmentId !== segment.id || chunk.chunkIndex !== chunks++ ||
        !chunk.text.endsWith('\r\n')) invalid();
      bytes += getUtf8ByteLength(chunk.text);
      if (chunks === 1 && !chunk.text.startsWith(BROWSER_LOG_CSV_HEADER)) invalid();
      const text = chunks === 1 ? chunk.text.slice(BROWSER_LOG_CSV_HEADER.length) : chunk.text;
      if (!text) return;
      for (const line of text.slice(0, -2).split('\r\n')) {
        const fields = line.split(',');
        const at = Number(fields[1]);
        const value = Number(fields[4]);
        if (fields.length !== 14 || !/^\d+$/.test(fields[1]) || !Number.isSafeInteger(at) ||
          !/^\d+$/.test(fields[2]) || Date.parse(fields[0]) !== at ||
          fields.slice(3).some((f, i) => f && !(i < 5 ? /^-?\d+(\.\d+)?$/ : /^-?\d+$/).test(f)) ||
          !Number.isFinite(value) || value < 0) invalid();
        if (previous !== undefined && previous > at) throw new Error('時刻が逆転しています。元のCSVを確認してください。');
        // A delivery may share one timestamp across several consecutive rows.
        if (!interval || (previous !== undefined && at - previous > interval * (batchSize + 0.5))) {
          peak = undefined;
          run++;
        }
        batchSize = at === previous ? batchSize + 1 : 1;
        previous = at;
        firstAt ??= at;
        records++;
        row++;
        if (row < firstRow || row > lastRow || at < start || at > end) continue;
        rows++;
        if (!fields[4] || (['2', '3'].includes(fields[9]) && fields[8] !== '1')) {
          peak = undefined;
          run++;
          continue;
        }
        count++;
        sum += value;
        max = Math.max(value, max);
        const slot = Math.floor((at - start) * 319 / Math.max(1, end - start));
        const bar = bars[slot] ??= {
          min: value, max: value, sum: 0, count: 0, start: at, end: at, firstRun: run, lastRun: run,
        };
        bar.sum += value;
        bar.count++;
        bar.end = at;
        bar.lastRun = run;
        bar.min = Math.min(bar.min, value);
        bar.max = Math.max(bar.max, value);
        if (threshold === undefined || value <= threshold) peak = undefined;
        else if (peak) {
          peak.end = at;
          peak.lastRow = row;
          peak.max = Math.max(peak.max, value);
        } else {
          peak = { start: at, end: at, max: value, firstRow: row, lastRow: row };
          peakCount++;
          if (peaks.length < 50) peaks.push(peak);
        }
      }
    });
    if (chunks !== segment.chunkCount || bytes !== segment.sizeBytes || records !== segment.rowCount ||
      (segment.firstRowAt !== undefined && segment.firstRowAt !== firstAt) ||
      (segment.lastRowAt !== undefined && segment.lastRowAt !== previous)) invalid();
    if (segment.finish === 'disconnect' || segment.finish === 'stale') {
      gapCount++;
      if (gaps.length < 50) gaps.push({ from: segment.lastRowAt, detected: segment.detectedAt,
        resume: segments[index + 1]?.firstRowAt, cause: segment.finish });
    }
  }
  return {
    start, end, bars, rows, count, average: count ? sum / count : null, max: count ? max : null,
    gapCount, gaps, peaks, peakCount, threshold, note: first.note, interval: first.intervalMs,
    legacy: segments.some(s => !s.finish), stop: last.stopped ?? last.finish,
  };
}
