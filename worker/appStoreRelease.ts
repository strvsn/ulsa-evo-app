import type { RuntimeEnv } from './environment';
import { ApiError, jsonResponse, requireMethod } from './http';

// A fixed Apple ID keeps this endpoint from becoming an arbitrary URL proxy.
const APPLE_LOOKUP_URL = 'https://itunes.apple.com/lookup?id=6787422799&country=jp&entity=software';
const APPLE_APP_ID = 6787422799;
const APPLE_BUNDLE_ID = 'com.strvsn.ulsaEvoApp';
const APP_STORE_URL = 'https://apps.apple.com/jp/app/id6787422799';
const MAX_RESPONSE_BYTES = 64 * 1024;

interface AppleLookupResult {
  resultCount?: unknown;
  results?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const readLimitedResponse = async (response: Response): Promise<string> => {
  if (!response.body) throw new ApiError(502, 'app_store_invalid', 'App Store response is invalid');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ApiError(502, 'app_store_invalid', 'App Store response is invalid');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

export const handleAppStoreRelease = async (request: Request, env: RuntimeEnv): Promise<Response> => {
  requireMethod(request, ['GET']);
  let response: Response;
  try {
    response = await fetch(APPLE_LOOKUP_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new ApiError(503, 'app_store_unavailable', 'App Store release is unavailable');
  }
  if (!response.ok) {
    throw new ApiError(503, 'app_store_unavailable', 'App Store release is unavailable');
  }
  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > MAX_RESPONSE_BYTES) {
    throw new ApiError(502, 'app_store_invalid', 'App Store response is invalid');
  }
  const body = await readLimitedResponse(response);
  let payload: AppleLookupResult;
  try {
    payload = JSON.parse(body) as AppleLookupResult;
  } catch {
    throw new ApiError(502, 'app_store_invalid', 'App Store response is invalid');
  }
  const result = payload.resultCount === 1 && Array.isArray(payload.results) &&
    payload.results.length === 1 ? payload.results[0] : null;
  if (!isRecord(result) || result.trackId !== APPLE_APP_ID ||
      result.bundleId !== APPLE_BUNDLE_ID ||
      typeof result.version !== 'string' ||
      !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(result.version)) {
    throw new ApiError(503, 'app_store_unavailable', 'App Store release is unavailable');
  }
  return jsonResponse(request, env, {
    version: result.version,
    storeUrl: APP_STORE_URL,
    storefront: 'JP',
  });
};
