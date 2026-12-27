import { strFromU8, unzipSync } from 'fflate';
import { BROWSER_LOG_CSV_HEADER, formatBrowserLogCsvRow, getUtf8ByteLength } from './csv';
import { IDBFactory, IDBKeyRange, indexedDB as defaultIndexedDB } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserLogChunkRecord, BrowserLogSegmentRecord } from './types';
import {
  closeBrowserLogDbForTests,
  acquireBrowserLogWriterLease,
  deleteAllBrowserLogs,
  deleteBrowserLogSession,
  listAllBrowserLogSegments,
  listBrowserLogChunks,
  putBrowserLogChunk,
  putBrowserLogChunkAndSegment,
  putBrowserLogSegment,
  releaseBrowserLogWriterLease,
  renewBrowserLogWriterLease,
  streamBrowserLogChunks,
} from './store';

import { BrowserLogWriter } from './BrowserLogWriter';
import { reviewSession, saveSessionNote } from './review';
import { createEmptySensorData } from '../ble/sensorDataDefaults';

const DB_NAME = 'ulsa-evo-browser-logs';

Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: defaultIndexedDB });
Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange });

const segment = (overrides: Partial<BrowserLogSegmentRecord> = {}): BrowserLogSegmentRecord => ({
  id: 'segment-1',
  sessionId: 'session-1',
  filename: 'session-1.csv',
  startedAt: 1000,
  endedAt: 2000,
  rowCount: 1,
  sizeBytes: 8,
  chunkCount: 1,
  completed: true,
  retentionAnchorAt: 2000,
  ...overrides,
});

const chunk = (overrides: Partial<BrowserLogChunkRecord> = {}): BrowserLogChunkRecord => ({
  id: 'chunk-1',
  segmentId: 'segment-1',
  sessionId: 'session-1',
  chunkIndex: 0,
  text: 'row\r\n',
  ...overrides,
});

const deleteDatabase = async (): Promise<void> => {
  await closeBrowserLogDbForTests();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB deletion was blocked'));
  });
};

const createLegacyV1Database = async (): Promise<void> => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const opened = request.result;
      const segments = opened.createObjectStore('segments', { keyPath: 'id' });
      segments.createIndex('sessionId', 'sessionId', { unique: false });
      const chunks = opened.createObjectStore('chunks', { keyPath: 'id' });
      chunks.createIndex('sessionId', 'sessionId', { unique: false });
      chunks.createIndex('segmentId', 'segmentId', { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = db.transaction(['segments', 'chunks'], 'readwrite');
  const legacySegment = segment({ retentionAnchorAt: undefined });
  transaction.objectStore('segments').put(legacySegment);
  transaction.objectStore('chunks').put(chunk());
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  db.close();
};

describe('browser log IndexedDB store', () => {
  beforeEach(deleteDatabase);
  afterEach(deleteDatabase);

  it('restores interrupted data, sparse recording, notes and stop reason after reopening IndexedDB', async () => {
    const options = { now: () => 50000, segmentDurationMs: 500, flushRows: 1 };
    const writer = new BrowserLogWriter(options);
    await writer.start(0, 10000);
    const append = (timestamp: number) => writer.appendSample({
      sample: { ...createEmptySensorData(), timestamp, windSpeed: 3.125 },
    });
    await append(10000);
    await append(20000);
    await writer.interrupt('stale');
    await append(30000);
    await writer.interrupt();
    const stopped = await writer.stop(40000, 'switch');
    expect(stopped.sessions[0].segmentCount).toBe(3);
    await saveSessionNote(stopped.sessions[0], '屋上', 'メモ');
    await closeBrowserLogDbForTests();
    const reopened = (await new BrowserLogWriter(options).initialize()).sessions[0];
    const data = await reviewSession(reopened, new AbortController().signal, 3);
    expect(data).toMatchObject({ gapCount: 2, peakCount: 2, rows: 3, stop: 'switch', average: 3.125,
      note: { title: '屋上', memo: 'メモ' } });
    expect(data.gaps[0]).toMatchObject({ cause: 'stale', from: 20000, resume: 30000 });
    expect(data.gaps[1].resume).toBeUndefined();
    await deleteBrowserLogSession(reopened.sessionId);
    await expect(saveSessionNote(reopened, 'a', 'b')).rejects.toThrow();
    expect(await listAllBrowserLogSegments()).toEqual([]);
  });

  it.each([32, 65])('streams %i out-of-order chunks across bounded reads and stops on error', async count => {
    for (let i = count - 1; i >= 0; i--) {
      await putBrowserLogChunkAndSegment(chunk({ id: String(i), chunkIndex: i }), segment({ chunkCount: count }));
    }
    await putBrowserLogChunkAndSegment(chunk({ id: 'other', segmentId: 'segment-2' }), segment({ id: 'segment-2' }));
    const seen: number[] = [];
    await expect(streamBrowserLogChunks('segment-1', c => {
      if (c.chunkIndex === 31) throw new Error('cancel');
      seen.push(c.chunkIndex);
    })).rejects.toThrow('cancel');
    expect(seen).toHaveLength(31);
    seen.length = 0;
    await streamBrowserLogChunks('segment-1', c => seen.push(c.chunkIndex));
    expect(seen).toEqual(Array.from({ length: count }, (_, i) => i));
  });

  it('upgrades v1 data to the ordered chunk index without losing legacy records', async () => {
    await createLegacyV1Database();

    const segments = await listAllBrowserLogSegments();
    const streamed: BrowserLogChunkRecord[] = [];
    await streamBrowserLogChunks('segment-1', (record) => streamed.push(record));

    expect(segments).toHaveLength(1);
    expect(segments[0].retentionAnchorAt).toBeUndefined();
    expect(streamed.map((record) => record.text)).toEqual(['row\r\n']);

    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(upgraded.version).toBe(3);
    expect(upgraded.transaction('chunks').objectStore('chunks').indexNames.contains('segmentChunkOrder')).toBe(true);
    upgraded.close();
  });

  it('serializes writer leases across owners and allows takeover after release', async () => {
    expect(await acquireBrowserLogWriterLease('owner-a', 1000, 1000)).toBe(true);
    expect(await acquireBrowserLogWriterLease('owner-b', 1001, 1000)).toBe(false);
    expect(await renewBrowserLogWriterLease('owner-a', 1500, 1000)).toBe(true);
    expect(await renewBrowserLogWriterLease('owner-b', 1500, 1000)).toBe(false);

    await releaseBrowserLogWriterLease('owner-a');
    expect(await acquireBrowserLogWriterLease('owner-b', 1600, 1000)).toBe(true);
  });

  it('rolls back segment metadata when the atomic chunk commit violates the unique order index', async () => {
    await putBrowserLogChunkAndSegment(chunk(), segment());

    await expect(putBrowserLogChunkAndSegment(
      chunk({ id: 'chunk-duplicate-order' }),
      segment({ rowCount: 999, sizeBytes: 999 }),
    )).rejects.toBeTruthy();

    expect(await listAllBrowserLogSegments()).toEqual([segment()]);
    expect(await listBrowserLogChunks('segment-1')).toEqual([chunk()]);
  });

  it('deletes one session without touching another, then clears both stores', async () => {
    await putBrowserLogChunkAndSegment(chunk(), segment());
    await putBrowserLogChunkAndSegment(
      chunk({ id: 'chunk-2', segmentId: 'segment-2', sessionId: 'session-2' }),
      segment({ id: 'segment-2', sessionId: 'session-2', filename: 'session-2.csv' }),
    );

    await deleteBrowserLogSession('session-1');
    expect((await listAllBrowserLogSegments()).map((record) => record.sessionId)).toEqual(['session-2']);

    await deleteAllBrowserLogs();
    expect(await listAllBrowserLogSegments()).toEqual([]);
    expect(await listBrowserLogChunks('segment-2')).toEqual([]);
  });

  it('keeps a segment record writable independently before its first chunk', async () => {
    await putBrowserLogSegment(segment({ rowCount: 0, sizeBytes: 0, chunkCount: 0 }));
    expect(await listAllBrowserLogSegments()).toHaveLength(1);
  });
});

const readBytes = (file: File) => new Promise<Uint8Array>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(file);
});

const open = (request: IDBOpenDBRequest) => new Promise<IDBDatabase>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

describe('persistent log upgrade and export boundaries', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  });

  afterEach(async () => {
    await closeBrowserLogDbForTests();
    vi.unstubAllGlobals();
  });

  it('leaves the old DB and both original chunks intact if the v3 unique-index upgrade fails', async () => {
    const name = 'ulsa-evo-browser-logs';
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const segments = request.result.createObjectStore('segments', { keyPath: 'id' });
      segments.createIndex('sessionId', 'sessionId');
      const chunks = request.result.createObjectStore('chunks', { keyPath: 'id' });
      chunks.createIndex('sessionId', 'sessionId');
      chunks.createIndex('segmentId', 'segmentId');
      segments.add({ id: 'seg', sessionId: 'legacy', rowCount: 2 });
      // Simulate damaged ordering from a DB that lacked the unique compound key.
      for (const id of ['a', 'b']) {
        chunks.add({ id, segmentId: 'seg', sessionId: 'legacy', chunkIndex: 0, text: id });
      }
    };
    (await open(request)).close();
    await expect(listAllBrowserLogSegments()).rejects.toBeTruthy();
    await expect(listAllBrowserLogSegments()).rejects.toBeTruthy();
    const original = await open(indexedDB.open(name));
    try {
      expect(original.version).toBe(1);
      const tx = original.transaction(['segments', 'chunks']);
      const chunks = tx.objectStore('chunks').getAll();
      const segment = tx.objectStore('segments').get('seg');
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      expect(chunks.result.map(row => row.text)).toEqual(['a', 'b']);
      expect(segment.result).toMatchObject({ rowCount: 2, sessionId: 'legacy' });
    } finally {
      original.close();
    }
  });

  it.each(['session', 'header', 'wrong index', 'row break', 'tail', 'swapped', 'gap', 'truncated'])(
    'refuses a damaged %s after reopening and preserves the stored chunks',
    async damage => {
      const now = Date.parse('2026-10-18T03:00:00Z');
      const writer = new BrowserLogWriter({ now: () => now, flushRows: 1 });
      await writer.start(now, 100);
      for (const timestamp of [now, now + 100, now + 200]) {
        await writer.appendSample({ sample: { ...createEmptySensorData(), timestamp, windSpeed: 1 } });
      }
      await writer.stop(now + 300);
      const [segment] = await listAllBrowserLogSegments();
      const [first, middle, last] = await listBrowserLogChunks(segment.id);
      if (damage === 'session') await putBrowserLogChunk({ ...middle, sessionId: 'unrelated' });
      if (damage === 'wrong index') {
        await putBrowserLogChunk({ ...middle, chunkIndex: 3 });
        await putBrowserLogChunk({ ...last, chunkIndex: 1 });
        await putBrowserLogChunk({ ...middle, chunkIndex: 2 });
      }
      if (damage === 'header') await putBrowserLogChunk({ ...first, text: 'X' + first.text.slice(1) });
      if (damage === 'row break') await putBrowserLogChunk({ ...middle, text: middle.text.replace(',1.000,', ',1\r\n00,') });
      if (damage === 'tail') await putBrowserLogChunk({ ...last, text: last.text.slice(0, -2) + 'xx' });
      if (damage === 'swapped') {
        await putBrowserLogChunk({ ...middle, text: last.text });
        await putBrowserLogChunk({ ...last, text: middle.text });
      }
      if (damage === 'gap') await putBrowserLogChunk({ ...middle, chunkIndex: 3 });
      if (damage === 'truncated') await putBrowserLogChunk({ ...last, text: last.text.slice(0, -3) });
      const damaged = await listBrowserLogChunks(segment.id);
      await closeBrowserLogDbForTests();
      const restored = new BrowserLogWriter({ now: () => now + 400 });
      await expect(restored.prepareExport()).rejects.toThrow('ZIP作成を中止');
      expect(await listBrowserLogChunks(segment.id)).toEqual(damaged);
    },
  );

  it('rotates at exactly 30 minutes and reopens before creating a ZIP', async () => {
    const start = Date.parse('2026-10-18T03:00:00Z');
    const end = start + 30 * 60_000;
    const writer = new BrowserLogWriter({ now: () => end });
    await writer.start(start, 100);
    for (const timestamp of [start, end - 100, end]) {
      await writer.appendSample({ sample: { ...createEmptySensorData(), timestamp, windSpeed: 1.25 } });
    }
    const stopped = await writer.stop(end);
    expect(stopped).toMatchObject({ confirmedRows: 3, interruptionCount: 0, completedSegmentCount: 2 });
    await closeBrowserLogDbForTests();
    const segments = (await listAllBrowserLogSegments()).sort((a, b) => a.startedAt - b.startedAt);
    expect(segments).toMatchObject([
      { rowCount: 2, finish: 'rotate', lastRowAt: end - 100 },
      { rowCount: 1, finish: 'manual', firstRowAt: end },
    ]);
    const reopened = new BrowserLogWriter({ now: () => end });
    const zip = unzipSync(await readBytes((await reopened.prepareExport()).file));
    expect(Object.keys(zip).sort()).toEqual(segments.map(segment => segment.filename).sort());
    expect(Object.values(zip).map(chunk => strFromU8(chunk).trim().split('\r\n').length - 1).sort()).toEqual([1, 2]);
  });

  it('fills a segment exactly to the byte limit and moves the next complete row into a new CSV', async () => {
    const start = Date.parse('2026-10-18T03:00:00Z');
    const samples = [0, 100, 200].map(offset => ({
      ...createEmptySensorData(), timestamp: start + offset, windSpeed: 1.25,
    }));
    const lines = samples.map(sample => formatBrowserLogCsvRow(sample));
    // Scale the production 10 MiB limit down to exercise both sides of the boundary.
    const segmentMaxBytes = getUtf8ByteLength(BROWSER_LOG_CSV_HEADER + lines[0] + lines[1]);
    const writer = new BrowserLogWriter({ now: () => start + 500, segmentMaxBytes });
    await writer.start(start, 100);
    for (const sample of samples) await writer.appendSample({ sample, receivedAt: sample.timestamp });
    const status = await writer.stop(start + 300);
    expect(status).toMatchObject({ confirmedRows: 3, completedSegmentCount: 2, interruptionCount: 0 });
    const segments = (await listAllBrowserLogSegments()).sort((a, b) => a.startedAt - b.startedAt);
    expect(segments).toMatchObject([
      { sizeBytes: segmentMaxBytes, rowCount: 2, finish: 'rotate' },
      { rowCount: 1, finish: 'manual' },
    ]);
    const zip = unzipSync(await readBytes((await writer.prepareExport()).file));
    expect(strFromU8(zip[segments[0].filename])).toBe(BROWSER_LOG_CSV_HEADER + lines[0] + lines[1]);
    expect(strFromU8(zip[segments[1].filename])).toBe(BROWSER_LOG_CSV_HEADER + lines[2]);
  });

  it('keeps two same-name CSVs distinct and excludes stored notes unless explicitly selected', async () => {
    const start = Date.parse('2026-10-18T03:00:00Z');
    const writer = new BrowserLogWriter({ now: () => start + 1000 });
    const record = async (offset: number, windSpeed: number) => {
      const timestamp = start + offset;
      await writer.start(timestamp, 100);
      await writer.appendSample({ sample: { ...createEmptySensorData(), timestamp, windSpeed } });
      const status = await writer.stop(timestamp + 100);
      return status.sessions.find(s => s.sessionId === status.sessionId)!;
    };
    const first = await record(0, 1.23);
    const second = await record(500, 4.56);
    const note = { title: '屋上', memo: '比較 #1' };
    await saveSessionNote(first, note.title, note.memo);
    await closeBrowserLogDbForTests();
    const segments = await listAllBrowserLogSegments();
    expect(segments).toHaveLength(2);
    const name = segments[0].filename;
    expect(segments[1].filename).toBe(name);
    const both = [first.sessionId, second.sessionId];
    const plain = unzipSync(await readBytes((await writer.prepareExport(both, 0, start)).file));
    expect(Object.keys(plain).sort()).toEqual([name, name.replace('.csv', '_2.csv')].sort());
    expect(Object.values(plain).map(csv => strFromU8(csv).split('\r\n')[1].split(',')[4]).sort())
      .toEqual(['1.230', '4.560']);
    await expect(writer.prepareExport(both, 0, start, null, note)).rejects.toThrow('1件ずつ');
    const selected = await writer.prepareExport(first.sessionId, 0, start, null, note);
    const withInfo = unzipSync(await readBytes(selected.file));
    expect(JSON.parse(strFromU8(withInfo['session.json']))).toMatchObject(note);
    expect(Object.keys(withInfo).sort()).toEqual(['session.json', name].sort());
    expect(await listAllBrowserLogSegments()).toEqual(segments);
  });
});
