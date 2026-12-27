import type { Esp32FirmwareArtifactIdentity } from '../../services/ota/esp32FirmwareIdentity';
import { InitialClaimInputError, InitialClaimExpiredError, claimInitialDemoSession, type InitialDemoSession } from '../../services/ota/initialDemoOta';
import { probeInitialPortalFromIos } from '../../services/ota/nativeSoftAp';
import { wait } from './otaPanelHelpers';

const CLAIM_TIMEOUT_MS = 2500;

export const initialClaimHttpStatus = (error: unknown): number | null => {
  const match = error instanceof Error
    ? error.message.match(/^Initial OTA session取得に失敗しました: HTTP (\d{3})$/)
    : null;
  return match ? Number(match[1]) : null;
};

export class InitialSessionClaimHttpError extends Error {
  constructor(readonly status: number) {
    super(`本体が初回更新要求を受け付けませんでした（応答番号 ${status}）`);
    this.name = 'InitialSessionClaimHttpError';
  }
}

export const waitForInitialDemoSession = async (
  identity: Esp32FirmwareArtifactIdentity,
  clientNonce: string,
  attempts = 8,
): Promise<InitialDemoSession> => {
  let lastHttpStatus: number | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CLAIM_TIMEOUT_MS);
    try {
      return await claimInitialDemoSession(identity, clientNonce, controller.signal);
    } catch (error) {
      if (error instanceof InitialClaimInputError || error instanceof InitialClaimExpiredError) throw error;
      if (error instanceof Error &&
          /^Initial OTA session応答が(?:JSONではありません|不正です)$/.test(error.message)) {
        throw error;
      }
      const status = initialClaimHttpStatus(error);
      if (status !== null) {
        lastHttpStatus = status;
        if ([400, 404, 409].includes(lastHttpStatus)) {
          throw new InitialSessionClaimHttpError(lastHttpStatus);
        }
      }
      if (attempt < attempts - 1) await wait(1000);
    } finally {
      clearTimeout(timeoutId);
    }
  }
  if (lastHttpStatus !== null) throw new InitialSessionClaimHttpError(lastHttpStatus);
  throw new Error('ULSA-EVO-INITIALへ接続できませんでした。端末のWi-Fi接続先を確認し、本体が白点灯の間に接続を再確認してください');
};

export async function claimNativeInitialSession(
  verifiedIdentity: Esp32FirmwareArtifactIdentity, nonce: string, autoJoinAvailable: boolean,
) {
  try {
    return await waitForInitialDemoSession(
      verifiedIdentity, nonce, autoJoinAvailable ? 8 : 17
    );
  } catch (error) {
    if (error instanceof InitialClaimInputError || error instanceof InitialClaimExpiredError) throw error;
    if (!autoJoinAvailable) throw error;
    const probe = await probeInitialPortalFromIos();
    if (probe.reachable) {
      if (error instanceof Error && /^Initial OTA session応答が/.test(error.message)) {
        throw new Error('本体がアプリの初回更新方式と異なる応答を返しました。ファームウェアの互換性を確認してください。（診断: 応答形式不一致）');
      }
      if (error instanceof InitialSessionClaimHttpError) {
        const detail = error.status === 404 ? '本体のInitial firmwareがこの初回更新方式に対応していません'
          : error.status === 409 ? '本体が別の初回更新試行を保持しています'
            : '本体がアプリの初回更新要求を受け付けませんでした';
        throw new Error(`${detail}。（応答番号 ${error.status}）`);
      }
      throw new Error('本体の更新ページには到達できますが、アプリ内の初回更新通信に失敗しました。（診断: 本体到達可）');
    }
    if (probe.reason === 'portalIdentity' || probe.reason === 'unexpectedResponse') {
      throw new Error(`本体以外のページから応答がありました。Wi-Fi接続先を確認してください。（応答番号 ${probe.httpStatus ?? 0}）`);
    }
    const code = typeof probe.errorCode === 'number' ? `・iOS code ${probe.errorCode}` : '';
    const reason = probe.reason === 'probeTimeout' ? '確認期限'
      : probe.reason === 'nativeNetworkError' ? 'iOS通信不可' : '検証機能に応答なし';
    throw new Error(`本体の更新ページに到達できません。Wi-Fiの接続先を確認してください。（診断: ${reason}${code}）`);
  }
}
