import type { RuntimeEnv } from './environment';
import { ApiError, jsonResponse, requireMethod } from './http';
import { productionDeployment } from './releaseIdentity';

// Independent from the Web build and iOS catalog. Only a confirmed public
// Google Play release may be registered. Unpublished by default.
function publishedAndroidRelease(raw?: string) {
  if (!raw || raw.length > 512) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || data.channel !== 'production' || typeof data.packageId !== 'string' ||
        !/^com\.strvsn\.[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)*$/.test(data.packageId) ||
        /\.(dev|debug|staging|test)$/i.test(data.packageId) ||
        typeof data.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.version) ||
        !Number.isSafeInteger(data.versionCode) || data.versionCode <= 0 || data.versionCode > 2100000000) return null;
    return { schemaVersion: 1, product: 'ulsa-evo-app', channel: 'production',
      packageId: data.packageId, version: data.version, versionCode: data.versionCode };
  } catch {
    return null;
  }
}

export async function handleAndroidRelease(request: Request, env: RuntimeEnv): Promise<Response> {
  requireMethod(request, ['GET']);
  const release = productionDeployment() && publishedAndroidRelease(env.ANDROID_PUBLIC_RELEASE);
  if (!release) throw new ApiError(404, 'android_release_unavailable', 'No confirmed Android release');
  return jsonResponse(request, env, release);
}
