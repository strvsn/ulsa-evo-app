import type { SensorData } from '../../types/ble';
export type ClockSource = 'F' | 'S' | 'I' | 'U';
export interface UsbIdentity {
    kind: 'identity';
    serial?: string;
    profile: 'demo' | 'initial';
    espVersion: string;
    espRevision: number;
    stmVersion: string;
    stmRevision: number;
    node: number;
    average: number;
    utcValid: number;
    hz: number;
    epoch: string;
}
export interface UsbMeasurement {
    kind: 'sample';
    node: number;
    hz: number;
    source: ClockSource;
    epoch: string;
    seq: number;
    tick: number;
    dropped: number;
    quality?: number;
    data: SensorData;
}
type RecordLine = UsbMeasurement | UsbIdentity | {
    kind: 'unsupported';
};
const U32 = 0xffffffff;
const hex8 = /^[A-F0-9]{8}$/;
const decimal = /^(?:0|[1-9]\d*)$/;
const fixed = /^-?(?:0|[1-9]\d*)\.\d{2}$/;
const uint = (text: string, limit = 255) => decimal.test(text) && Number(text) <= limit ? Number(text) : NaN;
const numeric = (text: string) => fixed.test(text) ? Number(text) : NaN;
const rates = [0, 1, 2, 5, 10, 25, 50];
const averages = [0, 1, 4, 8, 16, 32, 64];
export function crc16(text: string): string {
    let value = 0xffff;
    for (let i = 0; i < text.length; i++) {
        value ^= text.charCodeAt(i) << 8;
        for (let bit = 0; bit < 8; bit++) {
            value = ((value << 1) ^ ((value & 0x8000) ? 0x1021 : 0)) & 0xffff;
        }
    }
    return value.toString(16).toUpperCase().padStart(4, '0');
}
function identity(p: string[]): UsbIdentity | null {
    const [, , model, serial, profile, espVersion, revision, stmVersion, stm, id, avg, utc, rate, epoch] = p;
    if (p.length !== 14 || model !== 'ULSA-EVO' ||
        (serial !== '-' && !/^[A-F0-9]{12}$/.test(serial)) ||
        (profile !== 'demo' && profile !== 'initial') ||
        !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(espVersion) ||
        !hex8.test(stmVersion) || !hex8.test(epoch) || !['-1', '0', '1'].includes(utc))
        return null;
    const espRevision = uint(revision, U32), stmRevision = uint(stm, U32), node = uint(id);
    const hz = uint(rate), average = uint(avg);
    if (![espRevision, stmRevision, node].every(Number.isFinite) ||
        !rates.includes(hz) || !averages.includes(average))
        return null;
    return { kind: 'identity', serial: serial === '-' ? undefined : serial,
        profile, espVersion, espRevision, stmVersion, stmRevision, node, average,
        utcValid: Number(utc), hz, epoch };
}
function makeData(node: number, valid: boolean, values: number[]): SensorData | null {
    const [windDirection, windSpeed, headingSpeed, temperature, soundSpeed] = values;
    if (!Number.isFinite(node) || !values.every(Number.isFinite) ||
        windDirection < 0 || windDirection >= 360 || windSpeed < 0 || windSpeed > 100 ||
        Math.abs(headingSpeed) > 100 || Math.abs(temperature) > 100 ||
        soundSpeed < (valid ? 250 : 0) || soundSpeed > 450)
        return null;
    return { nodeId: node, sensorStatus: Number(valid), windDirection, windSpeed, headingSpeed,
        temperature, soundSpeed, timestamp: 0 };
}
const previousLine = /^Node:(\d{1,3}) Valid:([01]) Dir: *(\d{1,3})deg Speed: *(\d+\.\d{2})m\/s(?: A: *[+-]\d+\.\d{2}m\/s B: *[+-]\d+\.\d{2}m\/s)? Head: *([+-]\d+\.\d{2})m\/s Temp: *(-?\d+\.\d)degC Sound: *(\d+\.\d{2})m\/s$/;
export function decodeLine(line: string): RecordLine | null {
    if (line.length > 192 || /[^ -~]/.test(line))
        return null;
    if (line.startsWith('Node:')) {
        const fields = line.match(previousLine);
        if (!fields || !makeData(uint(fields[1]), fields[2] === '1', fields.slice(3).map(Number)))
            return null;
        return { kind: 'unsupported' };
    }
    const marker = line.length - 5;
    if (!line.startsWith('$EVO') || line[marker] !== '*' ||
        crc16(line.slice(1, marker)) !== line.slice(marker + 1))
        return null;
    const p = line.slice(1, marker).split(',');
    if (p[1] !== '1')
        return null;
    if (p[0] === 'EVOID')
        return identity(p);
    if (p[0] !== 'EVO' || p.length !== 20)
        return null;
    const node = uint(p[2]), seq = uint(p[3], 65535), tick = uint(p[4], U32);
    const hz = uint(p[5]), valid = uint(p[6], 1), cause = uint(p[7]);
    const status = uint(p[13]), service = uint(p[14]), ntc = uint(p[15]);
    const dropped = uint(p[16], U32), source = p[17], epoch = p[18], quality = uint(p[19]);
    if (![node, seq, tick, valid, cause, status, service, dropped].every(Number.isFinite) ||
        !rates.includes(hz) || ![0, 1, 2, 3, 255].includes(ntc) ||
        (source !== 'F' && source !== 'S' && source !== 'I' && source !== 'U') ||
        (!hz && source !== 'I' && source !== 'U') || (hz && source === 'U') || !hex8.test(epoch) ||
        (source === 'F' ? !(quality <= 15 && cause === 255 && service === 255 && ntc === 255)
            : quality !== 255 || cause > 12) ||
        Boolean(valid) !== ((status & 192) === 192))
        return null;
    const data = makeData(node, !!valid, p.slice(8, 13).map(numeric));
    if (!data)
        return null;
    data.statusProtocolVersion = 3;
    data.statusFlags = status;
    if (source === 'F') {
        if (quality !== 0)
            data.sensorStatus = 0;
        return { kind: 'sample', node, seq, tick, hz, dropped, source, epoch, quality, data };
    }
    data.serviceStatus = service;
    data.activeCause = cause;
    data.ntcReadingStatus = ntc;
    if (cause !== 0 && cause !== 2)
        data.sensorStatus = 0;
    return { kind: 'sample', node, seq, tick, hz, dropped, source, epoch, data };
}
export interface TimedMeasurement extends UsbMeasurement {
    receivedAt: number;
    missing: number;
    restart: boolean;
}
export interface UsbStats {
    damaged: number;
    outOfOrder: number;
    missing: number;
    invalid: number;
    accepted: number;
    restarts: number;
}
interface OpeningSample {
    frame: UsbMeasurement;
    at: number;
    monotonic: number;
}
function sameIdentity(info: UsbIdentity, sample: UsbMeasurement) {
    return info.epoch === sample.epoch && info.node === sample.node && info.hz === sample.hz;
}
class UsbOpening {
    readonly rows: OpeningSample[] = [];
    identity?: UsbIdentity;
    add(frame: UsbMeasurement, at: number, monotonic: number) {
        const last = this.rows.at(-1)?.frame;
        if (last && !this.continues(last, frame)) {
            this.rows.length = 0;
            this.identity = undefined;
        }
        if (this.rows.length === 128)
            this.rows.shift();
        this.rows.push({ frame, at, monotonic });
    }
    private continues(last: UsbMeasurement, frame: UsbMeasurement) {
        const stride = frame.source === 'F' ? 50 / frame.hz : 1;
        if (frame.epoch !== last.epoch || frame.node !== last.node || frame.hz !== last.hz ||
            frame.source !== last.source || frame.dropped !== last.dropped ||
            ((frame.seq - last.seq) & 0xffff) !== stride)
            return false;
        const elapsed = (frame.tick - last.tick) >>> 0;
        if (frame.source === 'S')
            return elapsed === 1000 / frame.hz;
        if (frame.source === 'F')
            return Math.abs(elapsed - 1000 / frame.hz) <= 2;
        return elapsed <= 3000;
    }
    ready() {
        const first = this.rows[0], last = this.rows.at(-1);
        if (!last || last === first)
            return false;
        return last.monotonic - first.monotonic >= 250;
    }
    origin() {
        const first = this.rows[0];
        return this.rows.reduce((t, row) => Math.min(t, row.at - ((row.frame.tick - first.frame.tick) >>> 0)), first.at);
    }
}
export class UsbReader {
    private partial = '';
    private exceeded = false;
    private last?: TimedMeasurement;
    private unsupported = false;
    private opening?: UsbOpening;
    private retired = new Set<string>();
    readonly stats: UsbStats = { damaged: 0, outOfOrder: 0, missing: 0, invalid: 0, accepted: 0, restarts: 0 };
    constructor(private readonly sample: (value: TimedMeasurement) => void, private readonly identify: (value: UsbIdentity) => void, private readonly requireUpdate?: () => void, mode: 'live' | 'replay' = 'replay') {
        if (mode === 'live')
            this.opening = new UsbOpening();
    }
    push(chunk: string, receivedAt = Date.now(), monotonic = performance.now()) {
        if (this.unsupported)
            return;
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk[i];
            if (c === '\n') {
                const line = this.partial.replace(/\r$/, '');
                this.partial = '';
                this.exceeded = false;
                if (line.startsWith('$EVO') || line.startsWith('Node:'))
                    this.process(line, receivedAt, monotonic);
                if (this.unsupported)
                    return;
            }
            else if (c === '$') {
                if (this.partial.startsWith('$EVO'))
                    this.stats.damaged++;
                this.partial = c;
                this.exceeded = false;
            }
            else if (!this.exceeded) {
                if (this.partial.length < 193)
                    this.partial += c;
                else {
                    if (this.partial.startsWith('$EVO') || this.partial.startsWith('Node:'))
                        this.stats.damaged++;
                    this.partial = '';
                    this.exceeded = true;
                }
            }
        }
        const opening = this.opening;
        if (opening?.ready()) {
            this.opening = undefined;
            const origin = opening.origin();
            for (const { frame, at } of opening.rows)
                this.accept(frame, at, origin);
            if (opening.identity)
                this.identify(opening.identity);
        }
    }
    private process(line: string, at: number, monotonic: number) {
        const item = decodeLine(line);
        if (!item) {
            this.stats.damaged++;
            return;
        }
        const pending = this.opening?.rows.at(-1)?.frame;
        const last = this.last;
        if (item.kind === 'identity') {
            if (last && sameIdentity(item, last))
                this.identify(item);
            else if (pending && this.opening && sameIdentity(item, pending))
                this.opening.identity = item;
            return;
        }
        if (item.kind === 'unsupported') {
            if (last || pending)
                this.stats.outOfOrder++;
            else {
                this.unsupported = true;
                this.requireUpdate?.();
            }
            return;
        }
        if (this.opening)
            this.opening.add(item, at, monotonic);
        else
            this.accept(item, at, at);
    }
    private accept(item: UsbMeasurement, at: number, origin: number) {
        const last = this.last;
        if (this.retired.has(item.epoch)) {
            this.stats.outOfOrder++;
            return;
        }
        const restart = !!last && last.epoch !== item.epoch;
        let missing = 0;
        let timestamp = origin;
        if (last && !restart) {
            const delta = (item.seq - last.seq) & 0xffff;
            const elapsed = (item.tick - last.tick) >>> 0;
            const stride = item.source === 'F' ? 50 / item.hz : 1;
            if (item.node !== last.node || item.source !== last.source || item.hz !== last.hz ||
                delta === 0 || delta >= 0x8000 || delta % stride || elapsed >= 0x80000000 ||
                (elapsed === 0 && item.source !== 'I' && item.source !== 'U')) {
                this.stats.outOfOrder++;
                return;
            }
            missing = delta / stride - 1;
            timestamp = last.data.timestamp + elapsed;
        }
        else if (restart && last) {
            this.retired.add(last.epoch);
            if (this.retired.size > 16)
                this.retired.delete(this.retired.values().next().value!);
            this.stats.restarts++;
            timestamp = Math.max(at, last.data.timestamp + 1);
        }
        item.data.timestamp = timestamp;
        this.stats.missing += missing;
        if (!item.data.sensorStatus)
            this.stats.invalid++;
        this.stats.accepted++;
        this.last = { ...item, receivedAt: at, missing, restart };
        this.sample(this.last);
    }
}
