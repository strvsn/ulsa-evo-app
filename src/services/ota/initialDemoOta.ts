import type { Esp32FirmwareArtifactIdentity } from './esp32FirmwareIdentity';
import type { Esp32OtaSession } from './esp32OtaTransfer';
import type { SoftApCredentials } from './nativeSoftAp';

export const INITIAL_DEMO_SOFT_AP: SoftApCredentials = {
  ssid: 'ULSA-EVO-INITIAL',
  password: 'ulsa-evo-initial',
};

export interface InitialDemoSession extends Esp32OtaSession {
  contractVersion: 1;
  purpose: 'esp32_ota';
  sessionOrigin: 'initial_setup';
  firmwareProfile: 'initial';
  targetProfile: 'demo';
  remainingSeconds: number;
}

const randomHex = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
};

export const createInitialDemoClientNonce = (): string => randomHex(32);

export class InitialClaimInputError extends Error {}
export class InitialClaimExpiredError extends Error {}

export const claimInitialDemoSession = async (
  identity: Esp32FirmwareArtifactIdentity,
  clientNonce: string,
  signal?: AbortSignal
): Promise<InitialDemoSession> => {
  // Contract v1. Even a malformed claim can reserve the device for this client.
  if (identity.profile !== 'demo' || identity.dirty !== false ||
      typeof clientNonce !== 'string' || !/^[0-9a-f]{64}$/.test(clientNonce) ||
      typeof identity.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(identity.sha256) ||
      typeof identity.commit !== 'string' || !/^[0-9a-f]{40}$/.test(identity.commit) ||
      typeof identity.version !== 'string' || identity.version.length > 11 ||
      !/^\d+\.\d+\.\d+$/.test(identity.version) ||
      !Number.isInteger(identity.revision) || identity.revision < 1 || identity.revision > 0xffffffff) {
    throw new InitialClaimInputError('更新データを確認できません。初回セットアップをやり直してください。');
  }
  const request = {
    redirect: 'error',
    method: 'POST',
    cache: 'no-store',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contractVersion: 1,
      clientNonce,
      artifactSha256: identity.sha256,
      version: identity.version,
      revision: identity.revision,
      commit: identity.commit,
    }),
    signal,
    targetAddressSpace: 'local',
  } as RequestInit & { targetAddressSpace: 'local' };
  const response = await fetch('http://192.168.4.1/initial/ota-session', request);
  if (response.status !== 200 || response.redirected) {
    throw new Error(`Initial OTA session取得に失敗しました: HTTP ${response.status}`);
  }
  const session = await response.json().catch(() => {
    throw new Error('Initial OTA session応答がJSONではありません');
  }) as InitialDemoSession;
  if (
    !session || session.contractVersion !== 1 ||
    session.sessionOrigin !== 'initial_setup' ||
    session.firmwareProfile !== 'initial' ||
    session.targetProfile !== 'demo' ||
    session.purpose !== 'esp32_ota' ||
    session.ssid !== INITIAL_DEMO_SOFT_AP.ssid ||
    session.password !== INITIAL_DEMO_SOFT_AP.password ||
    typeof session.token !== 'string' || !/^[0-9a-f]{32}$/.test(session.token) ||
    !Number.isInteger(session.remainingSeconds) || session.remainingSeconds < 0 || session.remainingSeconds > 300 ||
    session.ip !== '192.168.4.1'
  ) {
    throw new Error('Initial OTA session応答が不正です');
  }
  if (!session.remainingSeconds) {
    throw new InitialClaimExpiredError('更新用Wi-Fiの有効期限が切れました。更新の準備からやり直してください。');
  }
  return session;
};
