#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const distRoot = join(projectRoot, 'dist');
const output = join(distRoot, 'sw.js');
const cachePrefix = 'ulsa-evo-shell-';

const walk = (directory) => readdirSync(directory).sort().flatMap((name) => {
  const file = join(directory, name);
  const info = lstatSync(file);
  if (info.isSymbolicLink()) throw new Error(`PWA asset is a symlink: ${file}`);
  if (info.isDirectory()) return walk(file);
  if (!info.isFile()) throw new Error(`Unsupported PWA asset: ${file}`);
  return [file];
});

export const createServiceWorker = (directory) => {
  const validated = walk(directory).filter((file) => {
    const path = relative(directory, file).replaceAll('\\', '/');
    if (path === '.DS_Store' || path === 'sw.js') return false;
    if (!/^(?:index\.html|manifest\.json|(?:assets\/)?[a-zA-Z0-9_./-]+\.(?:js|css|png|svg|webp|ico))$/.test(path)
        || path.split('/').some((part) => part.startsWith('.'))
        || path.includes('..')) {
      throw new Error(`Unexpected PWA asset: ${path}`);
    }
    return true;
  });
  // Standalone artwork isn't used by the shell. Keep it available online,
  // and restore precaching automatically if a client asset references it.
  const artwork = new Set(['app-logo-ios-512.png', 'app-logo-web-512.png']);
  for (const file of validated) {
    if (!artwork.size || !/\.(?:html|js|css|json|svg)$/.test(file)) continue;
    const bytes = readFileSync(file);
    for (const name of artwork) if (bytes.includes(name)) artwork.delete(name);
  }
  const files = validated.filter(file => {
    const path = relative(directory, file).replaceAll('\\', '/');
    return !path.startsWith('assets/') || !artwork.has(path.slice('assets/'.length));
  });
  if (!files.some((file) => relative(directory, file) === 'index.html')) {
    throw new Error('PWA shell has no index.html');
  }
  // A failed integrity-checked installation must never delete an older active cache.
  const digest = createHash('sha256').update('integrity-v1\0');
  const integrity = {};
  const urls = files.map((file) => {
    const path = relative(directory, file).replaceAll('\\', '/');
    const payload = readFileSync(file);
    digest.update(`${path}\0${payload.length}\0`);
    digest.update(payload);
    integrity['/' + path] = 'sha256-' + createHash('sha256').update(payload).digest('base64');
    return `/${path}`;
  });
  const name = `${cachePrefix}${digest.digest('hex').slice(0, 16)}`;
  return `// Generated from the verified Web build. Do not edit dist/sw.js.\n`
    + `const CACHE_NAME = ${JSON.stringify(name)};\n`
    + `const CACHE_PREFIX = ${JSON.stringify(cachePrefix)};\n`
    + `const PRECACHE_URLS = ${JSON.stringify(urls)};\n`
    + `const PRECACHE_PATHS = new Set(PRECACHE_URLS);\n`
    + `const INTEGRITY = ${JSON.stringify(integrity)};\n`
    + "// Cache.addAll validates every response before committing the new shell.\n"
    + "// Never use an unverified successful HTTP response to fill a missing entry.\n"
    + "async function contentMatches(path, response) {\n"
    + "  if (!response || response.status !== 200) return false;\n"
    + "  const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());\n"
    + "  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(hash))) === INTEGRITY[path];\n"
    + "}\n"
    + "async function restoreMissing(path, response) {\n"
    + "  try {\n"
    + "    if (await contentMatches(path, response.clone())) {\n"
    + "      const cache = await caches.open(CACHE_NAME);\n"
    + "      await cache.put(path, response.clone());\n"
    + "    }\n"
    + "  } catch { /* Cache quota or read errors must not discard an online response. */ }\n"
    + "  return response;\n"
    + "}\n"
    + "async function fromShellOrNetwork(request, url) {\n"
    + "  if (url.search) return fetch(request);\n"
    + "  try {\n"
    + "    const hit = await (await caches.open(CACHE_NAME)).match(request);\n"
    + "    if (hit) return hit;\n"
    + "  } catch { /* Try the original request once. */ }\n"
    + "  const response = await fetch(request);\n"
    + "  return restoreMissing(url.pathname, response);\n"
    + "}\n"
    + `self.addEventListener('message', event => {\n`
    + `  if (event.data?.type !== 'EVO_SHELL_CHECK' || !event.ports[0]) return;\n`
    + `  event.waitUntil((async () => {\n`
    + `    try {\n`
    + `      const cache = await caches.open(CACHE_NAME);\n`
    + `      const keys = new Set((await cache.keys()).map(request => request.url));\n`
    + `      let ready = PRECACHE_URLS.every(path => keys.has(new URL(path, self.location.origin).href));\n`
    + "      if (ready) {\n"
    + "        for (const path of PRECACHE_URLS) {\n"
    + "          if (/\\.(?:js|css)$/.test(path) && !await contentMatches(path, await cache.match(path))) {\n"
    + "            ready = false;\n"
    + "            break;\n"
    + "          }\n"
    + "        }\n"
    + "      }\n"
    + `      event.ports[0].postMessage({ ready });\n`
    + `    } catch { event.ports[0].postMessage({ ready: false }); }\n`
    + `  })());\n`
    + `});\n`
    + `self.addEventListener('install', (event) => {\n`
    + `  event.waitUntil((async () => {\n`
    + `    const cache = await caches.open(CACHE_NAME);\n`
    + `    try { await cache.addAll(PRECACHE_URLS.map(path => new Request(new URL(path, self.location.origin), { integrity: INTEGRITY[path] }))); }\n`
    + `    catch (error) { await caches.delete(CACHE_NAME); throw error; }\n`
    + `  })());\n`
    + `});\n`
    + `self.addEventListener('activate', (event) => {\n`
    + `  event.waitUntil((async () => {\n`
    + `    for (const name of await caches.keys()) {\n`
    + `      if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) await caches.delete(name);\n`
    + `    }\n`
    + `  })());\n`
    + `});\n`
    + `self.addEventListener('fetch', (event) => {\n`
    + `  const request = event.request;\n`
    + `  const url = new URL(request.url);\n`
    + `  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;\n`
    + `  if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/dashboard')) {\n`
    + `    event.respondWith((async () => {\n`
    + `      try {\n`
    + `        const response = await fetch(request);\n`
    + "        if (response.ok) {\n"
    + "          try {\n"
    + "            if (!(await (await caches.open(CACHE_NAME)).match('/index.html'))) {\n"
    + "              return restoreMissing('/index.html', response);\n"
    + "            }\n"
    + "          } catch { /* Keep online navigation available. */ }\n"
    + "          return response;\n"
    + "        }\n"
    + `      } catch { /* Fall back to the last complete app shell. */ }\n`
    // A cached /index.html may have followed a redirect to /. Navigation rejects a redirected response.
    + "      const cached = await (await caches.open(CACHE_NAME)).match('/index.html');\n"
    + "      if (!cached) return Response.error();\n"
    + "      return cached.redirected ? new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: cached.headers }) : cached;\n"
    + `    })());\n`
    + `  } else if (PRECACHE_PATHS.has(url.pathname)) {\n`
    + `    event.respondWith(fromShellOrNetwork(request, url));\n`
    // An old worker can control a newer page until all previous tabs close.
    + `  } else if (!url.search && /^\\/assets\\/[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8}\\.(js|css)$/.test(url.pathname)) {\n`
    + `    event.respondWith((async () => {\n`
    + `      try {\n`
    + `        for (const name of await caches.keys()) {\n`
    + `          if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;\n`
    + `          const hit = await caches.match(request, { cacheName: name });\n`
    + `          if (hit) return hit;\n`
    + `        }\n`
    + `      } catch { /* Storage unavailable: use the original request. */ }\n`
    + `      return fetch(request);\n`
    + `    })());\n`
    + `  }\n`
    + `});\n`;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const expected = createServiceWorker(distRoot);
  if (process.argv.includes('--verify')) {
    if (readFileSync(output, 'utf8') !== expected) throw new Error('PWA Service Worker does not match dist assets');
    console.log('PWA Service Worker matches the complete Web build');
  } else {
    writeFileSync(output, expected);
    console.log('PWA Service Worker generated');
  }
}
