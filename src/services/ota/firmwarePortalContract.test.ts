import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmLegacyOtaMigration } from '../../components/ble-settings/otaAuthorizationFlow';
import { isPhysicalAuthorizationGranted } from '../../components/ble-settings/otaPanelHelpers';
import { useWebEsp32Check } from '../../components/ble-settings/useWebEsp32Check';
import { createStm32SyncProbeProof, doesStm32SyncProbeProofMatch } from '../../components/ble-settings/stm32SyncProbeProof';
import { Esp32UploadRejected, uploadEsp32Firmware } from './esp32OtaTransfer';
import { INITIAL_DEMO_SOFT_AP } from './initialDemoOta';
import {
  cancelStm32FirmwareUpdate, monitorStm32FirmwareWrite, probeStm32BootloaderSync,
  readStm32UpdateHttpStatus, startStm32FirmwareWrite, Stm32HttpStatusError,
  Stm32SyncProbeRejectedError, uploadStm32FirmwarePackage,
} from './stm32OtaTransfer';

// Synthetic wire examples from ESP32 1.0.3 r12 web_portal_handlers.cpp,
// ota_manager.cpp and stm32_update_manager.cpp. Never contact a real portal.
const demo = { ssid: 'ULSA-EVO-OTA-abc', token: 'a'.repeat(32), ip: '192.168.4.1', password: 'example', nodeId: 0 };
const claim = {
  ...INITIAL_DEMO_SOFT_AP, token: 'a'.repeat(32), ip: demo.ip, contractVersion: 1,
  sessionOrigin: 'initial_setup', firmwareProfile: 'initial', targetProfile: 'demo',
  purpose: 'esp32_ota', remainingSeconds: 120,
};
const identity = {
  profile: 'demo' as const, version: '1.0.3', revision: 12, dirty: false,
  sha256: 'a'.repeat(64), commit: 'b'.repeat(40),
};
const status = {
  state: 'Portal Active', portalActive: true, updating: false, error: null,
  appDriven: true, recoveryPortal: false, initialSetup: false, sessionOrigin: 'ble',
  purpose: 'esp32_ota', targetProfile: null, ssid: demo.ssid, nodeId: 0,
  progress: 0, uploadedBytes: 0, totalBytes: 0, remainingSeconds: 119,
  firmwareVersion: identity.version, firmwareVersionCode: 0x7e010003,
  firmwareRevision: 12, firmwareCommit: identity.commit, firmwareProfile: 'demo', firmwareDirty: false, firmwareBuildContract: 'd'.repeat(64),
};
const initial = {
  ...status, initialSetup: true, sessionOrigin: 'initial_setup',
  ssid: claim.ssid, firmwareProfile: 'initial', targetProfile: 'demo',
};
const recovery = {
  ...status, appDriven: false, recoveryPortal: true, sessionOrigin: 'recovery', ssid: 'ULSA-EVO-ESP32-REC-abc',
};
const wrongPurpose = { error: 'wrong_purpose', required: 'stm32_update', purpose: 'esp32_ota' };
const request = vi.fn<typeof fetch>();
const reply = (body: unknown, code = 200) => request.mockResolvedValueOnce(
  new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } }),
);
const routes = () => request.mock.calls.map(([url, init]) => {
  const endpoint = new URL(String(url));
  expect(endpoint.origin).toBe('http://192.168.4.1');
  if (endpoint.pathname !== '/initial/ota-session') expect(endpoint.searchParams.get('token') === demo.token).toBe(true);
  return (init?.method ?? 'GET') + ' ' + endpoint.pathname;
});

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Android 17 Chrome', permissions: { query: async () => ({ state: 'granted' }) } });
  vi.stubGlobal('fetch', request.mockReset().mockRejectedValue(new Error('Unexpected request')));
  vi.stubGlobal('XMLHttpRequest', undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function check(initialSetup: boolean) {
  const firmware = { identity, file: new File(['example'], 'demo.bin'), releaseId: 'example' };
  const { result, unmount } = renderHook(() => useWebEsp32Check({
    active: true, initial: initialSetup, nonce: '0'.repeat(64), session: initialSetup ? null : demo,
    firmware, release: firmware.releaseId,
  }));
  try {
    await act(() => result.current.check());
    return result.current.ready;
  } finally {
    unmount();
  }
}

describe('Portal contract / Initial and Demo', () => {
  it('does not use legacy migration consent as physical authorization', () => {
    const legacy = {
      ...demo, protocolVersion: 2, lastOpCode: 1, lastOp: 'preparePortal', resultCode: 0, result: 'ok',
      stateCode: 0, progress: 0, flags: 4, portalActive: false, updating: false, hasCredentials: true,
      error: false, uploadedBytes: 0, totalBytes: 0, remainingSeconds: 120,
    } as const;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(confirmLegacyOtaMigration(legacy, 'example')).toBe(false);
    expect(confirmLegacyOtaMigration(legacy, 'example')).toBe(true);
    expect(isPhysicalAuthorizationGranted(legacy)).toBe(false);
    expect(isPhysicalAuthorizationGranted({ ...legacy, protocolVersion: 3 })).toBe(false);
    expect(isPhysicalAuthorizationGranted({ ...legacy, protocolVersion: 3, physicalAuthGranted: true })).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(routes()).toEqual([]);
  });

  it('claims exactly one Demo artifact before checking Initial status', async () => {
    reply(claim);
    reply(initial);
    expect(await check(true)).toBe(true);
    expect(routes()).toEqual(['POST /initial/ota-session', 'GET /status']);
    const init = request.mock.calls[0][1]!;
    expect(init.cache).toBe('no-store');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(String(init.body).length).toBeLessThanOrEqual(512);
    expect(JSON.parse(String(init.body))).toEqual({
      contractVersion: 1, clientNonce: '0'.repeat(64), artifactSha256: identity.sha256,
      version: identity.version, revision: identity.revision, commit: identity.commit,
    });
  });

  it.each([
    [400, { error: 'invalid_session_request' }], [404, { error: 'not_found' }],
    [409, { error: 'session_claimed' }], [200, { purpose: 'stm32_update' }],
    [200, { token: true }], [200, { token: 'f'.repeat(31) }], [200, { token: 'g'.repeat(32) }],
    [200, { remainingSeconds: 301 }], [200, { remainingSeconds: 0 }], [200, { targetProfile: 'initial' }],
  ] as const)('stops at claim HTTP %i (#%#)', async (code, body) => {
    reply(code === 200 ? { ...claim, ...body } : body, code);
    expect(await check(true)).toBe(false);
    expect(routes()).toEqual(['POST /initial/ota-session']);
  });

  it.each([
    [true, initial, true], [true, { ...initial, remainingSeconds: undefined }, false],
    [true, { ...initial, appDriven: false }, false], [true, { ...initial, recoveryPortal: true }, false],
    [true, { ...initial, state: 'Updating' }, false], [true, { ...initial, targetProfile: null }, false],
    [false, { ...status, recoveryPortal: true }, false], [false, { ...status, firmwareProfile: 'initial' }, false],
    [false, { ...status, remainingSeconds: 301 }, false], [true, { ...initial, firmwareProfile: 'demo' }, false],
    [true, { ...initial, initialSetup: false }, false], [true, recovery, false],
    [false, status, true], [false, recovery, false], [false, initial, false],
    [false, { ...status, sessionOrigin: 'recovery' }, false],
    [false, { ...status, purpose: 'stm32_update' }, false],
    [false, { ...status, remainingSeconds: 0 }, false],
    // Legacy Demo can omit optional metadata, but not the matching SSID.
    [false, { portalActive: true, updating: false, ssid: demo.ssid }, true],
    [false, { portalActive: true, updating: false }, false],
  ] as const)('checks status against the expected mode (#%#)', async (first, body, ready) => {
    if (first) reply(claim);
    reply(body);
    expect(await check(first)).toBe(ready);
    expect(routes()).toEqual(first ? ['POST /initial/ota-session', 'GET /status'] : ['GET /status']);
  });

  it('does not repeat a claim on forbidden status', async () => {
    reply(claim);
    reply({ error: 'forbidden' }, 403);
    expect(await check(true)).toBe(false);
    expect(routes()).toEqual(['POST /initial/ota-session', 'GET /status']);
  });
});

function multipart(status: number, responseText: string) {
  const xhr = { status, responseText, upload: {}, open: vi.fn(), send: vi.fn(), setRequestHeader: vi.fn() };
  vi.stubGlobal('XMLHttpRequest', class { constructor() { return xhr; } });
  return (path: string, part: string) => {
    expect(xhr.open).toHaveBeenCalledOnce();
    expect(xhr.open.mock.calls[0][0]).toBe('POST');
    const url = new URL(xhr.open.mock.calls[0][1]);
    expect(url.origin + url.pathname).toBe('http://192.168.4.1' + path);
    expect(url.searchParams.get('token') === demo.token).toBe(true);
    expect(xhr.send).toHaveBeenCalledOnce();
    expect(Array.from(xhr.send.mock.calls[0][0].keys())).toEqual([part]);
    Reflect.get(xhr, 'onload')();
    return xhr;
  };
}

describe('Portal contract / ESP32 upload', () => {
  it.each([
    [200, '<html><head><title>ULSA EVO - Update Success</title></head><body><h1>Update Complete</h1></body></html>', 'accepted'],
    [200, '<title>ULSA EVO - Update Success</title>', 'unknown'],
    [403, 'Forbidden', 'rejected'], [409, 'Initial setup session is not claimed', 'rejected'],
    [400, 'Demo firmware SHA-256 mismatch', 'rejected'], [500, 'Update failed: example', 'rejected'],
    [409, JSON.stringify({ ...wrongPurpose, required: 'esp32_ota', purpose: 'stm32_update' }), 'unknown'],
    [200, '<title>ULSA EVO App OTA</title>', 'unknown'],
    [200, '<title>ULSA EVO Firmware Update</title>', 'unknown'],
    [200, '<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>', 'unknown'], [204, '', 'unknown'],
  ] as const)('classifies upload response HTTP %i (#%#)', async (code, body, outcome) => {
    const respond = multipart(code, body);
    const upload = uploadEsp32Firmware(demo, new File(['example'], 'firmware.bin'));
    respond('/doUpdate', 'firmware');
    if (outcome === 'accepted') await expect(upload).resolves.toBe(body);
    else if (outcome === 'rejected') await expect(upload).rejects.toBeInstanceOf(Esp32UploadRejected);
    else await expect(upload).rejects.not.toBeInstanceOf(Esp32UploadRejected);
  });
});

const release = {
  id: 'example', title: 'Example', publishedAt: '2026-01-01T00:00:00Z',
  tagName: 'stm32-1.0.0-field.1', releaseTag: 'stm32-1.0.0-field.1',
  assetName: 'example.ulsa-stm32pkg', target: 'ULSA_EVO_STM32_F411', version: '1.0.0',
  buildProfile: 'field', rdpPolicy: 'preserve', requiresAdmin: false,
  size: 1024, packageSha256: 'c'.repeat(64), downloadUrl: '/example', downloadTokenUrl: '/example', latest: true,
} as const;
const staged = {
  bootloaderSyncOk: null, bootloaderSyncAttempts: 0, bootloaderSyncResponse: 0, bootloaderSyncError: null,
  phase: 'ready_to_write', packageReady: true, canCancel: true, canWrite: true,
  scratchBytes: 1024, totalBytes: 1024, packageBytes: release.size, packageSha256: release.packageSha256,
  writtenBytes: 0, packageVerifiedBytes: 1024, verifiedBytes: 0, progress: 100, nodeId: 0, target: release.target,
  version: release.version, releaseTag: release.releaseTag, buildProfile: release.buildProfile,
  rdpPolicy: release.rdpPolicy, sessionBound: true, sessionExpectedNodeId: 0,
  sessionTarget: release.target, sessionReleaseTag: release.releaseTag, error: null,
} as const;
const synced = {
  ...staged, bootloaderSyncOk: true, bootloaderSyncAttempts: 1,
  bootloaderSyncResponse: 0, bootloaderSyncError: null,
};

describe('Portal contract / STM32', () => {
  it.each([[403, { error: 'forbidden' }], [409, wrongPurpose]] as const)(
    'does not confuse HTTP %i with a package status', async (code, body) => {
      reply(body, code);
      await expect(readStm32UpdateHttpStatus(demo)).rejects.toMatchObject({ httpStatus: code });
      expect(routes()).toEqual(['GET /stm32/status']);
    },
  );

  it('requires matching package and session after upload and sync probe', async () => {
    const respond = multipart(200, JSON.stringify(staged));
    const upload = uploadStm32FirmwarePackage(demo, new File(['example'], release.assetName), undefined, release.packageSha256);
    const xhr = respond('/stm32/package', 'package');
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('X-ULSA-STM32-Package-SHA256', release.packageSha256);
    expect(createStm32SyncProbeProof(demo, release, await upload)).toBeNull();
    reply(synced);
    const state = await probeStm32BootloaderSync(demo);
    const proof = createStm32SyncProbeProof(demo, release, state);
    expect(doesStm32SyncProbeProofMatch(proof, demo, release, state)).toBe(true);
    expect(doesStm32SyncProbeProofMatch(proof, { ...demo, token: 'changed' }, release, state)).toBe(false);
    for (const change of [
      { sessionBound: false }, { sessionTarget: 'other' }, { sessionReleaseTag: 'other' },
      { packageBytes: 1 }, { packageSha256: '0'.repeat(64) }, { bootloaderSyncOk: false },
    ]) expect(doesStm32SyncProbeProofMatch(proof, demo, release, { ...state, ...change })).toBe(false);
    expect(routes()).toEqual(['POST /stm32/sync-probe']);
  });

  it.each([
    ['status', 202, readStm32UpdateHttpStatus], ['write', 200, startStm32FirmwareWrite],
    ['sync-probe', 206, probeStm32BootloaderSync], ['cancel', 202, cancelStm32FirmwareUpdate],
  ] as const)('rejects a mismatched HTTP success code for %s', async (_, code, send) => {
    reply(synced, code);
    await expect(send(demo)).rejects.toMatchObject({ httpStatus: code });
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects status 206 even with a matching package body', async () => {
    const respond = multipart(206, JSON.stringify(staged));
    const upload = uploadStm32FirmwarePackage(demo, new File(['example'], release.assetName), undefined, release.packageSha256);
    respond('/stm32/package', 'package');
    await expect(upload).rejects.toMatchObject({ httpStatus: 206 });
  });

  it('keeps conflict responses distinct from successful operations', async () => {
    reply(staged, 409);
    await expect(probeStm32BootloaderSync(demo)).rejects.toBeInstanceOf(Stm32SyncProbeRejectedError);
    reply(staged, 409);
    await expect(startStm32FirmwareWrite(demo)).rejects.toBeInstanceOf(Stm32HttpStatusError);
    reply(staged, 409);
    await expect(cancelStm32FirmwareUpdate(demo)).rejects.toBeInstanceOf(Stm32HttpStatusError);
    expect(routes()).toEqual(['POST /stm32/sync-probe', 'POST /stm32/write', 'POST /stm32/cancel']);
  });

  it.each(['complete', 'recovery_required'] as const)('follows 202 with GET until %s', async phase => {
    const writing = { ...synced, phase: 'writing', progress: 0, totalBytes: 768, canWrite: false, canCancel: false, writeStartPending: true };
    reply(writing, 202);
    const initialStatus = await startStm32FirmwareWrite(demo);
    expect(initialStatus.phase).toBe('writing');
    reply({
      ...writing, phase, writeStartPending: false, writtenBytes: 768, verifiedBytes: 768,
      ...(phase === 'complete' ? { progress: 100 } : {
        recoveryReason: 'restart_unknown', recoveryStage: 'restart_confirming',
      }),
    });
    const final = await monitorStm32FirmwareWrite({ session: demo, initialStatus, pollIntervalMs: 1, overallTimeoutMs: 1000 });
    expect(final.phase).toBe(phase);
    expect(routes()).toEqual(['POST /stm32/write', 'GET /stm32/status']);
  });
});
