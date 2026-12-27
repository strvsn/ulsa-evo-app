import { describe, expect, it } from 'vitest';
import {
  formatProductSerialForDisplay, nfcOpenUrlForRoutingId, parseProductSerial, routingIdFromAppUrl,
  routingIdFromOpenUrl, routingIdFromSerial, routingIdFromServiceData,
} from './routing';

describe('NFC route v2', () => {
  it('uses the public product serial raw bytes in the URL and advertisement', async () => {
    expect(await routingIdFromSerial('1234567890AB')).toBe('1234567890ab');
    expect(nfcOpenUrlForRoutingId('1234567890ab'))
      .toBe('https://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890ab');
  });

  it('adds one display-only hyphen without changing the route identity', async () => {
    expect(formatProductSerialForDisplay('1A2B3C4D5E6F')).toBe('1A2B3C-4D5E6F');
    expect(formatProductSerialForDisplay('1a2b3c4d5e6f')).toBe('1A2B3C-4D5E6F');
    expect(formatProductSerialForDisplay('000000000000')).toBeNull();
    expect(await routingIdFromSerial('1A2B3C4D5E6F')).toBe('1a2b3c4d5e6f');
  });

  it('does not invent an ID for blank, sentinel, or malformed serials', async () => {
    for (const value of ['000000000000', 'FFFFFFFFFFFF', '1234567890ab', '1234-567890AB', '', '123']) {
      expect(parseProductSerial(value)).toBeNull();
      expect(await routingIdFromSerial(value)).toBeNull();
    }
  });

  it('accepts only the exact link shape and clears no unrelated URL', () => {
    expect(routingIdFromOpenUrl('https://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890ab'))
      .toBe('1234567890ab');
    expect(routingIdFromAppUrl('https://app.ulsa-evo.strvsn.net/#nfc=v2-1234567890ab'))
      .toBe('1234567890ab');
    expect(routingIdFromAppUrl('https://app.ulsa-evo.strvsn.net/dashboard#nfc=v2-1234567890ab'))
      .toBe('1234567890ab');
    for (const value of [
      'https://ulsa-evo.strvsn.net/app/open#nfc=v1-570b1a706ff4',
      'https://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890AB',
      'https://ulsa-evo.strvsn.net/app/open#nfc=v2-000000000000',
      'https://ulsa-evo.strvsn.net/app/open#nfc=v2-ffffffffffff',
      'http://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890ab',
      'https://ulsa-evo.strvsn.net/other#nfc=v2-1234567890ab',
      'https://ulsa-evo.strvsn.net.evil.test/app/open#nfc=v2-1234567890ab',
    ]) expect(routingIdFromOpenUrl(value)).toBeNull();
    expect(routingIdFromAppUrl('https://app.ulsa-evo.strvsn.net/#nfc=v1-570b1a706ff4')).toBeNull();
  });

  it.each([
    'https://user@ulsa-evo.strvsn.net/app/open',
    'https://@ulsa-evo.strvsn.net/app/open',
    'https://ulsa-evo.strvsn.net:8443/app/open',
    'https://ulsa-evo.strvsn.net/app/other/../open',
    'https://ulsa-evo.strvsn.net/app/open?another=target',
    'https://ulsa-evo.strvsn.net/app/open?',
    ' https://ulsa-evo.strvsn.net/app/open',
    'https://ulsa-evo.strvsn.net/app/open/extra',
  ])('never directs a connection using a noncanonical path %s', path => {
    expect(routingIdFromOpenUrl(`${path}#nfc=v2-1234567890ab`)).toBeNull();
  });

  it('rejects extraneous characters, short IDs and noncanonical Web URLs', () => {
    for (const fragment of ['1234567890ab ', '1234567890ab\n', '1234567890a', '1234567890ab0', '1234567890ab#']) {
      expect(routingIdFromOpenUrl(`https://ulsa-evo.strvsn.net/app/open#nfc=v2-${fragment}`)).toBeNull();
    }
    expect(routingIdFromAppUrl('https://app.ulsa-evo.strvsn.net/?other=yes#nfc=v2-1234567890ab')).toBeNull();
  });

  it('rejects old or malformed advertisement lengths', () => {
    const bytes = Uint8Array.from([...Array(14).fill(0), 0x12, 0x34, 0x56, 0x78, 0x90, 0xab]);
    expect(routingIdFromServiceData(new DataView(bytes.buffer))).toBe('1234567890ab');
    expect(routingIdFromServiceData(new DataView(bytes.buffer, 0, 14))).toBeNull();
    expect(routingIdFromServiceData(new DataView(Uint8Array.from([...bytes, 0]).buffer))).toBeNull();
    expect(routingIdFromServiceData(new DataView(new Uint8Array(20).buffer))).toBeNull();
  });
});
