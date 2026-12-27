import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserLogChunkRecord, BrowserLogSegmentRecord } from './types';
const storeMock = vi.hoisted(() => ({
    chunks: new Map<string, BrowserLogChunkRecord>(),
    segments: new Map<string, BrowserLogSegmentRecord>(),
    leaseOwner: null as string | null,
    failAtomicCommits: false,
}));
vi.mock('./store', () => ({
    putBrowserLogSegment: vi.fn(async (segment: BrowserLogSegmentRecord) => {
        storeMock.segments.set(segment.id, { ...segment });
    }),
    putBrowserLogSegments: vi.fn(async (segments: BrowserLogSegmentRecord[]) => {
        for (const segment of segments)
            storeMock.segments.set(segment.id, { ...segment });
    }),
    putBrowserLogChunk: vi.fn(async (chunk: BrowserLogChunkRecord) => {
        storeMock.chunks.set(chunk.id, { ...chunk });
    }),
    putBrowserLogChunkAndSegment: vi.fn(async (chunk: BrowserLogChunkRecord, segment: BrowserLogSegmentRecord) => {
        if (storeMock.failAtomicCommits)
            throw new DOMException('quota', 'QuotaExceededError');
        storeMock.chunks.set(chunk.id, { ...chunk });
        storeMock.segments.set(segment.id, { ...segment });
    }),
    listBrowserLogSegments: vi.fn(async (sessionId: string) => Array.from(storeMock.segments.values()).filter((segment) => segment.sessionId === sessionId)),
    listAllBrowserLogSegments: vi.fn(async () => Array.from(storeMock.segments.values())
        .sort((a, b) => a.startedAt - b.startedAt || a.filename.localeCompare(b.filename))),
    listBrowserLogChunks: vi.fn(async (segmentId: string) => Array.from(storeMock.chunks.values()).filter((chunk) => chunk.segmentId === segmentId)),
    deleteBrowserLogSession: vi.fn(async (sessionId: string) => {
        for (const [id, segment] of storeMock.segments) {
            if (segment.sessionId === sessionId)
                storeMock.segments.delete(id);
        }
        for (const [id, chunk] of storeMock.chunks) {
            if (chunk.sessionId === sessionId)
                storeMock.chunks.delete(id);
        }
    }),
    deleteBrowserLogSessions: vi.fn(async (sessionIds: string[]) => {
        const targets = new Set(sessionIds);
        for (const [id, segment] of storeMock.segments) {
            if (targets.has(segment.sessionId))
                storeMock.segments.delete(id);
        }
        for (const [id, chunk] of storeMock.chunks) {
            if (targets.has(chunk.sessionId))
                storeMock.chunks.delete(id);
        }
    }),
    deleteAllBrowserLogs: vi.fn(async () => {
        storeMock.segments.clear();
        storeMock.chunks.clear();
    }),
    streamBrowserLogChunks: vi.fn(async (segmentId: string, onChunk: (chunk: BrowserLogChunkRecord) => void) => {
        Array.from(storeMock.chunks.values())
            .filter((chunk) => chunk.segmentId === segmentId)
            .sort((a, b) => a.chunkIndex - b.chunkIndex)
            .forEach(onChunk);
    }),
    acquireBrowserLogWriterLease: vi.fn(async (ownerId: string) => {
        if (storeMock.leaseOwner && storeMock.leaseOwner !== ownerId)
            return false;
        storeMock.leaseOwner = ownerId;
        return true;
    }),
    renewBrowserLogWriterLease: vi.fn(async (ownerId: string) => storeMock.leaseOwner === ownerId),
    releaseBrowserLogWriterLease: vi.fn(async (ownerId: string) => {
        if (storeMock.leaseOwner === ownerId)
            storeMock.leaseOwner = null;
    }),
}));
import { BrowserLogWriter } from './BrowserLogWriter';
import { BROWSER_LOG_CSV_HEADER, formatBrowserLogCsvRow, formatBrowserLogFilenameTimestamp, formatBrowserLogTimestampIso, getUtf8ByteLength, } from './csv';
import type { SensorData } from '../../types/ble';
import { reviewSession, saveSessionNote } from './review';
import { strFromU8, unzipSync } from 'fflate';
const readFileBytes = (file: File): Promise<Uint8Array> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
});
const sample = (timestamp: number): SensorData => ({
    windDirection: 123.456,
    windSpeed: 1.23456,
    temperature: 24.567,
    soundSpeed: 344.1234,
    headingSpeed: 0.4567,
    sensorStatus: 1,
    statusProtocolVersion: 2,
    statusFlags: 192,
    serviceStatus: 6,
    activeCause: 0,
    ntcReadingStatus: 0,
    timestamp,
});
describe('browser log writer', () => {
    beforeEach(() => {
        storeMock.chunks.clear();
        storeMock.segments.clear();
        storeMock.leaseOwner = null;
        storeMock.failAtomicCommits = false;
    });
    it('records USB at device cadence and distinguishes missing and invalid measurements in exported CSV', async () => {
        const writer = new BrowserLogWriter({ now: () => 9000, flushRows: 5 });
        await writer.start(1000, 20, 'usb');
        for (let i = 0; i < 51; i++) {
            if (i === 20) {
                await writer.interrupt('stale');
                continue;
            }
            const row = { ...sample(1000 + i * 20), sensorStatus: i === 25 ? 0 : 1,
                windSpeed: i === 25 ? NaN : 1.25 };
            await writer.appendSample({ sample: row, receivedAt: 2500 });
        }
        const status = await writer.stop();
        expect(status).toMatchObject({ confirmedRows: 50, interruptionCount: 1 });
        const session = status.sessions[0];
        expect(session.sessionId).toMatch(/^usb-1000-/);
        const data = await reviewSession(session, new AbortController().signal, 1);
        expect(data).toMatchObject({ rows: 50, count: 49, gapCount: 1 });
        const files = unzipSync(await readFileBytes((await writer.prepareExport(session.sessionId)).file));
        expect(Object.keys(files)).toHaveLength(2);
        for (const [name, bytes] of Object.entries(files)) {
            expect(name).toMatch(/^ulsa_usb_/);
            expect(strFromU8(bytes).trim().split('\n').slice(1).every(row => row.split(',')[2] === '2500')).toBe(true);
        }
    });
    it('replays only selected rows even in repeated timestamp batches across chunks', async () => {
        const writer = new BrowserLogWriter({ now: () => 9000, flushRows: 2 });
        await writer.start(0, 20);
        for (const at of [0, 100, 400]) {
            for (const windSpeed of [1, 2, 4, 5, 3]) {
                await writer.appendSample({ sample: { ...sample(at), windSpeed } });
            }
        }
        const [session] = (await writer.stop()).sessions;
        const signal = new AbortController().signal;
        const peaks = await reviewSession(session, signal, 3.5);
        expect(peaks.peakCount).toBe(3);
        expect(peaks.bars[0]).toMatchObject({ min: 1, max: 5, sum: 15, count: 5 });
        expect(peaks.bars[0]?.lastRun).not.toEqual(peaks.bars[319]?.firstRun);
        await expect(reviewSession(session, signal, undefined, { ...peaks.peaks[0], lastRow: 0 })).rejects.toThrow();
        for (const p of peaks.peaks) {
            expect(await reviewSession(session, signal, undefined, p)).toMatchObject({ rows: 2, average: 4.5, max: 5 });
        }
        expect(await reviewSession(session, signal, 0.5)).toMatchObject({ peakCount: 2 });
        expect(await reviewSession(session, signal, undefined, { start: 100, end: 100 }))
            .toMatchObject({ rows: 5, average: 3 });
    });
    it('keeps rotation continuous, separates invalid, equal, and interrupted rows and protects notes', async () => {
        const writer = new BrowserLogWriter({ now: () => 9000, segmentDurationMs: 1500, flushRows: 1 });
        await writer.start(0, 1000);
        for (const [i, windSpeed] of [1, 2, 4, 2, 9, 5, 6, 0].entries()) {
            if (i === 6) {
                await writer.interrupt();
                await writer.interrupt();
            }
            await writer.appendSample({ sample: { ...sample(i * 1000), windSpeed, sensorStatus: i === 4 ? 0 : 1 } });
        }
        const status = await writer.stop();
        expect(status).toMatchObject({ confirmedRows: 8, interruptionCount: 1 });
        const session = status.sessions[0];
        const signal = new AbortController().signal;
        await saveSessionNote(session, 'privateTitle', 'privateMemo');
        const data = await reviewSession(session, signal, 1);
        expect(data).toMatchObject({ rows: 8, count: 7, max: 6, peakCount: 3, gapCount: 1, stop: 'manual',
            note: { title: 'privateTitle', memo: 'privateMemo' } });
        expect(data.peaks[0]).toEqual({ start: 1000, end: 3000, max: 4, firstRow: 2, lastRow: 4 });
        expect((await reviewSession(session, signal, 2, data.peaks[0])).count).toBe(3);
        const basic = unzipSync(await readFileBytes((await writer.prepareExport(session.sessionId)).file));
        expect(basic['session.json']).toBeUndefined();
        const zip = unzipSync(await readFileBytes((await writer.prepareExport(session.sessionId, 0, 9000, null, true)).file));
        const json = strFromU8(zip['session.json']);
        expect(json).not.toContain('private');
        const consent = { title: 'checkedTitle', memo: 'checkedMemo' };
        const withNote = await writer.prepareExport(session.sessionId, 0, 9000, null, consent);
        expect(JSON.parse(strFromU8(unzipSync(await readFileBytes(withNote.file))['session.json']))).toMatchObject(consent);
        await expect(writer.prepareExport(null, 0, 9000, null, consent)).rejects.toThrow('1件ずつ');
        expect(JSON.parse(json).files.map((f: {
            filename: string;
        }) => f.filename)).toEqual(Object.keys(basic));
        expect(Object.values(basic).reduce((n, csv) => n + strFromU8(csv).trim().split('\n').length - 1, 0)).toBe(8);
        const cancel = new AbortController();
        cancel.abort();
        await expect(reviewSession(session, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
        storeMock.chunks.clear();
        await expect(reviewSession(session, signal)).rejects.toThrow('一致しません');
    });
    it('only estimates after stable logging and resets at interruption', async () => {
        const writer = new BrowserLogWriter({ now: () => 50000, estimateStorage: async () => ({ quota: 1e8, usage: 0 }) });
        await writer.start(0, 1000);
        expect(writer.getStatus().remainingMinutes).toBeUndefined();
        for (let i = 0; i < 32; i++)
            await writer.appendSample({ sample: sample(i * 1000) });
        expect(writer.getStatus().remainingMinutes).toBeGreaterThan(0);
        expect((await writer.interrupt('stale')).remainingMinutes).toBeUndefined();
        await writer.stop();
    });
    it('formats BLE sensor samples as CSV rows', () => {
        expect(formatBrowserLogCsvRow(sample(1000), 1200))
            .toBe(`${formatBrowserLogTimestampIso(1000)},1000,1200,123.46,1.235,0.457,344.123,24.57,1,2,192,6,0,0\r\n`);
    });
    it('records receiving-terminal local time with an offset and keeps the original epoch', () => {
        const timestamp = Date.parse('2026-09-21T00:46:38.259Z');
        expect(formatBrowserLogTimestampIso(timestamp, 540)).toBe('2026-09-21T09:46:38.259+09:00');
        expect(formatBrowserLogFilenameTimestamp(timestamp, 540)).toBe('20260921_094638');
        expect(formatBrowserLogTimestampIso(timestamp, 345)).toBe('2026-09-21T06:31:38.259+05:45');
        expect(formatBrowserLogFilenameTimestamp(timestamp, 345)).toBe('20260921_063138');
        expect(formatBrowserLogTimestampIso(timestamp, -240)).toBe('2026-09-20T20:46:38.259-04:00');
        expect(formatBrowserLogTimestampIso(timestamp, 0)).toBe('2026-09-21T00:46:38.259+00:00');
        const row = formatBrowserLogCsvRow(sample(timestamp), timestamp + 10);
        const [localIso, epochMs, browserReceivedAtMs] = row.trim().split(',');
        expect(localIso).toMatch(/[+-]\d{2}:\d{2}$/);
        expect(Date.parse(localIso)).toBe(timestamp);
        expect(epochMs).toBe(String(timestamp));
        expect(browserReceivedAtMs).toBe(String(timestamp + 10));
    });
    it('distinguishes repeated local clock times in CSV while using the SD filename stem', () => {
        const beforeRollback = Date.parse('2026-11-01T05:30:00.000Z');
        const afterRollback = Date.parse('2026-11-01T06:30:00.000Z');
        expect(formatBrowserLogTimestampIso(beforeRollback, -240)).toBe('2026-11-01T01:30:00.000-04:00');
        expect(formatBrowserLogTimestampIso(afterRollback, -300)).toBe('2026-11-01T01:30:00.000-05:00');
        expect(formatBrowserLogFilenameTimestamp(beforeRollback, -240)).toBe('20261101_013000');
        expect(formatBrowserLogFilenameTimestamp(afterRollback, -300)).toBe('20261101_013000');
    });
    it('leaves measurements blank until their characteristics have reported', () => {
        expect(formatBrowserLogCsvRow({
            ...sample(1000),
            windDirection: Number.NaN,
            windSpeed: Number.NaN,
            soundSpeed: Number.NaN,
            headingSpeed: Number.NaN,
        }, 1200)).toBe(`${formatBrowserLogTimestampIso(1000)},1000,1200,,,,,24.57,1,2,192,6,0,0\r\n`);
    });
    it('checkpoints sparse samples without ending the session or duplicating a chunk', async () => {
        const writer = new BrowserLogWriter({ now: () => 1000 });
        const start = await writer.start(0);
        for (let i = 1; i <= 3; i++) {
            await writer.appendSample({ sample: sample(i * 10000), receivedAt: i * 10000 });
        }
        expect(storeMock.chunks.size).toBe(0);
        const saved = await writer.checkpoint();
        expect(saved).toMatchObject({ active: true, sessionId: start.sessionId, bufferedBytes: 0, rowCount: 3 });
        await writer.checkpoint();
        expect(storeMock.chunks.size).toBe(1);
        await writer.stop();
    });
    it('accounts for each queued row once across overlapping saves, loss and resume', async () => {
        const writer = new BrowserLogWriter({ now: () => 1000 });
        await writer.start(0);
        const append = (at: number) => writer.appendSample({ sample: sample(at) });
        await Promise.all([
            append(100), writer.checkpoint(), append(200), writer.checkpoint(),
            writer.interrupt('stale'), writer.interrupt(), append(700), writer.checkpoint(),
            writer.stop(), append(900)
        ]);
        expect(writer.getStatus()).toMatchObject({
            active: false, interruptionCount: 1, rowCount: 3, confirmedRows: 3, bufferedBytes: 0,
        });
        expect([...storeMock.segments.values()].map(s => [s.rowCount, s.finish])).toEqual([[2, 'stale'], [1, 'manual']]);
        expect([...storeMock.chunks.values()].map(c => c.text.replace(BROWSER_LOG_CSV_HEADER, '')))
            .toEqual([100, 200, 700].map(at => formatBrowserLogCsvRow(sample(at), 1000)));
    });
    it('keeps a failed checkpoint through expiry and retries exactly once on refresh', async () => {
        let now = 1000;
        const writer = new BrowserLogWriter({ now: () => now, retentionMs: 1000 });
        await writer.start();
        await writer.appendSample({ sample: sample(1100) });
        await writer.checkpoint();
        await writer.appendSample({ sample: sample(1200) });
        storeMock.failAtomicCommits = true;
        const failed = await writer.checkpoint();
        expect(failed).toMatchObject({ active: false, rowCount: 2, confirmedRows: 1, storageLimitReached: true });
        now = 4000;
        expect((await writer.refreshStorage()).error).toBe(failed.error);
        expect(storeMock.chunks.size).toBe(1);
        storeMock.failAtomicCommits = false;
        await writer.refreshStorage();
        expect(await writer.refreshStorage()).toMatchObject({
            active: false, confirmedRows: 2, rowCount: 2, bufferedBytes: 0, storageLimitReached: false, error: null,
        });
        expect(storeMock.chunks.size).toBe(2);
        expect([...storeMock.segments.values()][0]).toMatchObject({ completed: true, rowCount: 2, chunkCount: 2, finish: 'capacity' });
    });
    it('retains the original reason through a failed restart and a later successful checkpoint recovery', async () => {
        let low = false;
        const writer = new BrowserLogWriter({ now: () => 2000, minFreeBytes: 16,
            estimateStorage: async () => ({ usage: 0, quota: low ? 16 : 10000 }) });
        await writer.start(1000);
        await writer.appendSample({ sample: sample(1100) });
        low = true;
        expect(await writer.checkpoint()).toMatchObject({ active: false, confirmedRows: 0, storageLimitReached: true });
        await expect(writer.start(1200)).rejects.toThrow('未確定ログ');
        low = false;
        const recovered = await writer.refreshStorage();
        const signal = new AbortController().signal;
        expect(await reviewSession(recovered.sessions[0], signal)).toMatchObject({ rows: 1, stop: 'capacity' });
        await writer.start(3000);
        await writer.appendSample({ sample: sample(3100) });
        await writer.stop(3200);
        expect([...storeMock.segments.values()].map(row => row.finish)).toEqual(['capacity', 'manual']);
    });
    it('does not blame capacity for an unrelated failure, even after a failed restart', async () => {
        const writer = new BrowserLogWriter({ now: () => 2000 });
        await writer.start(1000);
        await writer.appendSample({ sample: sample(1100) });
        const { putBrowserLogChunkAndSegment } = await import('./store');
        vi.mocked(putBrowserLogChunkAndSegment).mockRejectedValueOnce(new Error('transaction aborted'));
        expect(await writer.checkpoint()).toMatchObject({ active: false, storageLimitReached: false });
        storeMock.failAtomicCommits = true;
        await expect(writer.start(1200)).rejects.toThrow('未確定ログ');
        storeMock.failAtomicCommits = false;
        const restored = await writer.refreshStorage();
        expect(await reviewSession(restored.sessions[0], new AbortController().signal))
            .toMatchObject({ rows: 1, stop: 'unknown' });
    });
    it('keeps the disconnect when storage cannot fit the first row after reconnect', async () => {
        const maxStoredBytes = getUtf8ByteLength(BROWSER_LOG_CSV_HEADER + formatBrowserLogCsvRow(sample(100), 120));
        const writer = new BrowserLogWriter({ maxStoredBytes, now: () => 1000 });
        await writer.start(0);
        await writer.appendSample({ sample: sample(100), receivedAt: 120 });
        await writer.interrupt('disconnect');
        const stopped = await writer.appendSample({ sample: sample(200), receivedAt: 220 });
        expect(stopped).toMatchObject({ active: false, confirmedRows: 1, storageLimitReached: true });
        expect(await reviewSession(stopped.sessions[0], new AbortController().signal))
            .toMatchObject({ stop: 'capacity', gapCount: 1, gaps: [{ cause: 'disconnect' }] });
    });
    it('restores only the committed prefix as unfinished after abrupt process loss', async () => {
        const writer = new BrowserLogWriter({ now: () => 1000 });
        await writer.start();
        await writer.appendSample({ sample: sample(1100) });
        await writer.checkpoint();
        await writer.appendSample({ sample: sample(1200) });
        storeMock.leaseOwner = null;
        const next = new BrowserLogWriter({ now: () => 2000 });
        expect(await next.initialize()).toMatchObject({
            active: false, storedRowCount: 1, sessions: [{ completed: false, endedAt: null, rowCount: 1 }],
        });
        await writer.stop();
    });
    it('drains queued rows on loss and splits the same session on the next real sample', async () => {
        const writer = new BrowserLogWriter({ flushRows: 100, now: () => 1000 });
        const start = await writer.start(0);
        const pending = writer.appendSample({ sample: sample(100), receivedAt: 120 });
        const cut = await writer.interrupt();
        await pending;
        expect(cut).toMatchObject({ active: true, bufferedBytes: 0, completedSegmentCount: 1 });
        await writer.interrupt();
        expect(storeMock.segments.size).toBe(1);
        await writer.appendSample({ sample: sample(5000), receivedAt: 5020 });
        const end = await writer.stop(6000);
        expect(end).toMatchObject({ sessionId: start.sessionId, rowCount: 2, completedSegmentCount: 2 });
        expect([...storeMock.segments.values()].map(s => [s.startedAt, s.endedAt, s.rowCount]))
            .toEqual([[0, 100, 1], [5000, 6000, 1]]);
        expect(await writer.prepareExport()).toMatchObject({ sessionCount: 1, segmentCount: 2 });
    });
    it('serializes a manual stop with an in-flight cut and rejects late samples', async () => {
        const writer = new BrowserLogWriter({ flushRows: 100, now: () => 2000 });
        await writer.start(1000);
        const writes = [
            writer.appendSample({ sample: sample(1100) }),
            writer.interrupt(),
            writer.stop(1200),
            writer.appendSample({ sample: sample(1300) }),
            writer.stop(1400)
        ];
        await Promise.all(writes);
        expect(writer.getStatus()).toMatchObject({ active: false, rowCount: 1, completedSegmentCount: 1 });
        expect([...storeMock.segments.values()].map(s => s.endedAt)).toEqual([1100]);
        expect(storeMock.leaseOwner).toBeNull();
    });
    it('stops on a failed final flush and preserves pending rows for a single recovery', async () => {
        const writer = new BrowserLogWriter({ flushRows: 100, now: () => 2000 });
        await writer.start(1000);
        await writer.appendSample({ sample: sample(1100) });
        storeMock.failAtomicCommits = true;
        const stopped = await writer.stop(1200);
        expect(stopped).toMatchObject({ active: false, rowCount: 1, storageLimitReached: true });
        expect(stopped.error).toBeTruthy();
        expect(stopped.bufferedBytes).toBeGreaterThan(0);
        expect(storeMock.leaseOwner).toBeNull();
        storeMock.failAtomicCommits = false;
        await writer.appendSample({ sample: sample(1500) });
        await writer.stop(1600);
        expect(storeMock.chunks.size).toBe(0);
        await writer.prepareExport();
        await writer.prepareExport();
        expect(storeMock.chunks.size).toBe(1);
        expect([...storeMock.segments.values()][0]).toMatchObject({ rowCount: 1, endedAt: 1100, finish: 'manual' });
    });
    it('flushes rows and splits files by segment duration', async () => {
        const writer = new BrowserLogWriter({
            segmentDurationMs: 1000,
            flushRows: 1,
            now: () => 0,
        });
        await writer.start(0);
        await writer.appendSample({ sample: sample(100), receivedAt: 120 });
        await writer.appendSample({ sample: sample(1200), receivedAt: 1220 });
        const status = await writer.stop(1300);
        const prepared = await writer.prepareExport();
        expect(status.active).toBe(false);
        expect(status.rowCount).toBe(2);
        expect(status.completedSegmentCount).toBe(2);
        expect(prepared.segmentCount).toBe(2);
        expect(prepared.sessionCount).toBe(1);
        expect(Array.from(storeMock.chunks.values()).map((chunk) => chunk.text).join('')).toContain(BROWSER_LOG_CSV_HEADER);
        expect(Array.from(storeMock.chunks.values()).map((chunk) => chunk.text).join('')).toContain(formatBrowserLogTimestampIso(1200));
        expect(Array.from(storeMock.segments.values()).map((segment) => segment.filename)).toEqual([
            `ulsa_ble_${formatBrowserLogFilenameTimestamp(0)}_01.csv`,
            `ulsa_ble_${formatBrowserLogFilenameTimestamp(1200)}_02.csv`
        ]);
    });
    it('keeps repeated start-stop sessions and exports every saved CSV', async () => {
        const writer = new BrowserLogWriter({ flushRows: 1, now: () => 0 });
        await writer.start(1000);
        await writer.appendSample({ sample: sample(1100), receivedAt: 1120 });
        await writer.stop(1200);
        await writer.start(2000);
        await writer.appendSample({ sample: sample(2100), receivedAt: 2120 });
        const status = await writer.stop(2200);
        const prepared = await writer.prepareExport();
        expect(status.storedSessionCount).toBe(2);
        expect(status.storedSegmentCount).toBe(2);
        expect(status.storedRowCount).toBe(2);
        expect(prepared.segmentCount).toBe(2);
        expect(prepared.sessionCount).toBe(2);
        expect(Array.from(storeMock.chunks.values()).map((chunk) => chunk.text).join('')).toContain(formatBrowserLogTimestampIso(1100));
        expect(Array.from(storeMock.chunks.values()).map((chunk) => chunk.text).join('')).toContain(formatBrowserLogTimestampIso(2100));
    });
    it('restores saved sessions with a new writer instance', async () => {
        const firstWriter = new BrowserLogWriter({ flushRows: 1, now: () => 0 });
        await firstWriter.start(1000);
        await firstWriter.appendSample({ sample: sample(1100), receivedAt: 1120 });
        await firstWriter.stop(1200);
        const restoredWriter = new BrowserLogWriter({ now: () => 5000 });
        const restoredStatus = await restoredWriter.initialize();
        const prepared = await restoredWriter.prepareExport();
        expect(restoredStatus.active).toBe(false);
        expect(restoredStatus.sessionId).toBeNull();
        expect(restoredStatus.storedSessionCount).toBe(1);
        expect(restoredStatus.storedRowCount).toBe(1);
        expect(restoredStatus.hasExportableData).toBe(true);
        expect(prepared.segmentCount).toBe(1);
    });
    it('grants legacy logs a full retention grace period before expiring them', async () => {
        storeMock.segments.set('legacy-segment', {
            id: 'legacy-segment',
            sessionId: 'legacy-session',
            filename: 'legacy.csv',
            startedAt: 0,
            endedAt: 100,
            rowCount: 1,
            sizeBytes: 10,
            chunkCount: 1,
            completed: true,
        });
        const migratedWriter = new BrowserLogWriter({ retentionMs: 1000, now: () => 10000 });
        const migrated = await migratedWriter.initialize();
        expect(migrated.storedSessionCount).toBe(1);
        expect(migrated.maintenanceNotice).toContain('30日の保持猶予');
        expect(storeMock.segments.get('legacy-segment')?.retentionAnchorAt).toBe(10000);
        const expiredWriter = new BrowserLogWriter({ retentionMs: 1000, now: () => 11001 });
        const expired = await expiredWriter.initialize();
        expect(expired.storedSessionCount).toBe(0);
        expect(expired.maintenanceNotice).toContain('自動削除');
    });
    it('deletes only expired sessions and preserves unexpired bytes', async () => {
        storeMock.segments.set('expired', {
            id: 'expired', sessionId: 'expired-session', filename: 'expired.csv', startedAt: 0, endedAt: 100,
            rowCount: 1, sizeBytes: 20, chunkCount: 1, completed: true, retentionAnchorAt: 100,
        });
        storeMock.segments.set('current', {
            id: 'current', sessionId: 'current-session', filename: 'current.csv', startedAt: 1500, endedAt: 1600,
            rowCount: 2, sizeBytes: 40, chunkCount: 1, completed: true, retentionAnchorAt: 1600,
        });
        const writer = new BrowserLogWriter({ retentionMs: 1000, now: () => 2000 });
        const status = await writer.initialize();
        expect(status.storedSessionCount).toBe(1);
        expect(status.storedBytes).toBe(40);
        expect(status.sessions[0]?.sessionId).toBe('current-session');
        expect(storeMock.segments.has('expired')).toBe(false);
        expect(storeMock.segments.has('current')).toBe(true);
    });
    it('removes zero-row orphan sessions left by an interrupted start', async () => {
        storeMock.segments.set('empty', {
            id: 'empty', sessionId: 'empty-session', filename: 'empty.csv', startedAt: 1000, endedAt: null,
            rowCount: 0, sizeBytes: getUtf8ByteLength(BROWSER_LOG_CSV_HEADER), chunkCount: 0, completed: false,
        });
        const writer = new BrowserLogWriter({ now: () => 2000 });
        const status = await writer.initialize();
        expect(status.storedSessionCount).toBe(0);
        expect(storeMock.segments.has('empty')).toBe(false);
    });
    it('accepts the exact logical capacity and safely stops before the next row', async () => {
        const row = formatBrowserLogCsvRow(sample(100), 120);
        const exactLimit = getUtf8ByteLength(BROWSER_LOG_CSV_HEADER) + getUtf8ByteLength(row);
        const writer = new BrowserLogWriter({
            maxStoredBytes: exactLimit,
            flushRows: 1,
            now: () => 0,
            estimateStorage: async () => null,
        });
        await writer.start(0);
        const exact = await writer.appendSample({ sample: sample(100), receivedAt: 120 });
        expect(exact.active).toBe(true);
        expect(exact.storedBytes).toBe(exactLimit);
        const stopped = await writer.appendSample({ sample: sample(200), receivedAt: 220 });
        expect(stopped.active).toBe(false);
        expect(stopped.rowCount).toBe(1);
        expect(stopped.error).toContain('保存上限');
        expect(stopped.storageLimitReached).toBe(true);
    });
    it('never drops an interrupted pending buffer when a new start is attempted', async () => {
        const writer = new BrowserLogWriter({ flushRows: 1, now: () => 1000 });
        await writer.start(1000);
        storeMock.failAtomicCommits = true;
        const interrupted = await writer.appendSample({ sample: sample(1100), receivedAt: 1120 });
        expect(interrupted.active).toBe(false);
        expect(interrupted.rowCount).toBe(1);
        expect(interrupted.bufferedBytes).toBeGreaterThan(0);
        await expect(writer.start(2000)).rejects.toThrow('未確定ログ');
        expect(writer.getStatus().rowCount).toBe(1);
        expect(writer.getStatus().bufferedBytes).toBeGreaterThan(0);
        storeMock.failAtomicCommits = false;
        const recovered = await writer.start(3000);
        expect(recovered.active).toBe(true);
        expect(recovered.storedSessionCount).toBe(1);
        await writer.stop(3100);
    });
    it('finalizes an interrupted segment during export and allows recording to restart', async () => {
        const writer = new BrowserLogWriter({ flushRows: 1, now: () => 1000 });
        await writer.start(1000);
        storeMock.failAtomicCommits = true;
        await writer.appendSample({ sample: sample(1100), receivedAt: 1120 });
        storeMock.failAtomicCommits = false;
        const prepared = await writer.prepareExport();
        expect(prepared.segmentCount).toBe(1);
        expect(writer.getStatus().bufferedBytes).toBe(0);
        await expect(writer.start(2000)).resolves.toMatchObject({ active: true });
        await writer.stop(2100);
    });
    it('enforces the origin reserve boundary without treating an unavailable estimate as failure', async () => {
        const headerBytes = getUtf8ByteLength(BROWSER_LOG_CSV_HEADER);
        const reserve = 16 * 1024 * 1024;
        const exactWriter = new BrowserLogWriter({
            minFreeBytes: reserve,
            estimateStorage: async () => ({ quota: reserve + headerBytes, usage: 0 }),
        });
        await expect(exactWriter.start(1000)).resolves.toMatchObject({ active: true });
        await exactWriter.stop(1001);
        const blockedWriter = new BrowserLogWriter({
            minFreeBytes: reserve,
            estimateStorage: async () => ({ quota: reserve + headerBytes - 1, usage: 0 }),
        });
        await expect(blockedWriter.start(1000)).rejects.toThrow('安全余裕');
        const unsupportedWriter = new BrowserLogWriter({ estimateStorage: async () => null });
        await expect(unsupportedWriter.start(1000)).resolves.toMatchObject({ active: true });
        await unsupportedWriter.stop(1001);
    });
    it('prevents two writers from recording against the same total-cap catalog concurrently', async () => {
        const first = new BrowserLogWriter({ now: () => 1000 });
        const second = new BrowserLogWriter({ now: () => 1000 });
        await first.start(1000);
        await expect(second.start(1100)).rejects.toThrow('別のタブ');
        await first.stop(1200);
        await expect(second.start(1300)).resolves.toMatchObject({ active: true });
        await second.stop(1400);
    });
    it('deletes one session or all sessions only while recording is stopped', async () => {
        const writer = new BrowserLogWriter({ flushRows: 1, now: () => 0 });
        await writer.start(1000);
        await writer.appendSample({ sample: sample(1100), receivedAt: 1120 });
        await expect(writer.deleteSession(writer.getStatus().sessionId!)).rejects.toThrow('ログ停止後');
        await writer.stop(1200);
        const sessionId = writer.getStatus().sessionId!;
        const deleted = await writer.deleteSession(sessionId);
        expect(deleted.storedSessionCount).toBe(0);
        await writer.start(2000);
        await writer.appendSample({ sample: sample(2100), receivedAt: 2120 });
        await writer.stop(2200);
        const cleared = await writer.deleteAll();
        expect(cleared.storedSessionCount).toBe(0);
        expect(storeMock.segments.size).toBe(0);
        expect(storeMock.chunks.size).toBe(0);
    });
});
