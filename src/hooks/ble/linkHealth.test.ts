import { describe, expect, it } from 'vitest';
import { LinkHealth, readLink, explainLoss, fields } from './linkHealth';

function packet(boot: number, token: number, previous: number, reason: number) {
  const data = new DataView(new ArrayBuffer(20));
  data.setUint8(0, 1);
  data.setUint8(1, 9);
  data.setUint32(2, boot, true);
  data.setUint32(6, token, true);
  data.setUint32(10, previous, true);
  data.setUint16(14, reason, true);
  data.setUint16(16, 24, true);
  data.setUint16(18, 450, true);
  return data;
}
describe('link health', () => {
  it('only attributes matched events and separates reboot from radio timeout', () => {
    const old = readLink(packet(1, 40, 0, 0));
    const next = readLink(packet(1, 42, 40, 0x208));
    expect(next).toMatchObject({ interval: 30, timeout: 4500 });
    expect(explainLoss(old, next)).toContain('タイムアウト');
    expect(explainLoss(old, readLink(packet(1, 42, 41, 0x208)))).toContain('対応する');
    expect(explainLoss(old, readLink(packet(2, 1, 0, 0)))).toContain('電圧低下');
    expect(readLink(new DataView(new ArrayBuffer(19)))).toBeNull();
    expect(readLink(packet(0, 0, 0, 0))).toBeNull();
    expect(explainLoss(null, null)).toContain('取得できません');
  });

  it('correlates only the last observed link and does not show another device’s history', async () => {
    const h = new LinkHealth();
    let valid = true;
    const connect = (id: string, data: DataView | null) =>
      h.connected(id, async () => data, () => valid);
    connect('a', packet(1, 99, 0, 0));
    await Promise.resolve(); await Promise.resolve();
    h.disconnected(true, '6');
    connect('a', packet(1, 100, 99, 0x208));
    await Promise.resolve(); await Promise.resolve();
    expect(h.status.result).toContain('タイムアウト');
    expect(h.status.history.find(e => e.detail.includes('OS 6'))).toBeDefined();
    h.disconnected(true);
    connect('b', packet(2, 110, 100, 0x208));
    await Promise.resolve(); await Promise.resolve();
    expect(h.status.result).toBe('');
    expect(h.status.history).toHaveLength(1);
    h.disconnected(true);
    connect('b', null);
    await Promise.resolve(); await Promise.resolve();
    expect(h.status.result).toContain('取得できません');
    h.disconnected(true);
    connect('b', packet(3, 1, 0, 0));
    valid = false;
    await Promise.resolve(); await Promise.resolve();
    expect(h.baseline).toBeNull();
  });

  it('bounds history during 24 simulated hours at 10Hz and detects single-field gaps', () => {
    const h = new LinkHealth();
    h.begin();
    let failures = 0;
    for (let i = 0; i < 864000; i++) {
      const now = h.since + i * 100;
      for (const field of fields) {
        if (field !== 'windSpeed' || i % 36000 >= 50) h.receive(field, now);
      }
      if (i % 10 === 0 && h.stale(now).includes('windSpeed') && !h.status.missing.length) {
        h.update({ missing: ['windSpeed'] });
        h.record('受信停止');
        failures++;
      }
    }
    expect(failures).toBe(24);
    expect(h.status.missing).toEqual([]);
    expect(h.status.history.length).toBe(20);
  });
});
