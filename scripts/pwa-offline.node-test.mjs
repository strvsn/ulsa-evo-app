import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { createServiceWorker } from './build-pwa-service-worker.mjs';

const checkedEntries = (directory, requests) => requests.map(request => {
  const url = new URL(request.url).pathname;
  const body = readFileSync(join(directory, url.slice(1)), 'utf8');
  assert.equal(request.integrity, 'sha256-' + createHash('sha256').update(body).digest('base64'));
  return [url, body];
});

const fixture = async (run) => {
  const directory = mkdtempSync(join(tmpdir(), 'ulsa-pwa-test-'));
  try {
    mkdirSync(join(directory, 'assets'));
    writeFileSync(join(directory, 'index.html'), '<main>EVO APP</main>');
    writeFileSync(join(directory, 'assets', 'index-abc.js'), 'console.log("ULSA")');
    writeFileSync(join(directory, 'manifest.json'), '{"name":"EVO APP"}');
    return await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

test('precache is deterministic, complete, and tied to bytes', () => fixture((directory) => {
  const first = createServiceWorker(directory);
  assert.equal(first, createServiceWorker(directory));
  assert.match(first, /\/index\.html/);
  assert.match(first, /\/assets\/index-abc\.js/);
  assert.match(first, /\/manifest\.json/);
  assert.doesNotMatch(first, /\/api\/firmware/);
  writeFileSync(join(directory, 'assets', 'index-abc.js'), 'console.log("CHANGED")');
  assert.notEqual(first, createServiceWorker(directory));
}));

test('unexpected files are rejected rather than published in an offline cache', () => fixture((directory) => {
  writeFileSync(join(directory, 'secret.pem'), 'private');
  assert.throws(() => createServiceWorker(directory), /Unexpected PWA asset/);
}));

test('offline navigation opens the cached shell; API and writes are never intercepted', async () => fixture(async (directory) => {
  const handlers = new Map();
  const cacheEntries = new Map();
  let networkCalls = 0;
  const cache = {
    async addAll(urls) {
      for (const [url, body] of checkedEntries(directory, urls)) {
        cacheEntries.set(url, { body, status: 200, arrayBuffer: () => new Response(body).arrayBuffer() });
      }
    },
    async keys() { return [...cacheEntries.keys()].map(path => ({ url: new URL(path, "https://app.example").href })); },
    async match(request) {
      const url = typeof request === 'string' ? request : new URL(request.url).pathname;
      return cacheEntries.get(url);
    },
  };
  const context = {
    self: {
      location: { origin: 'https://app.example' },
      addEventListener(type, handler) { handlers.set(type, handler); },
    },
    caches: {
      async open() { return cache; },
      async keys() { return []; },
      async delete() { return true; },
    },
    URL, Request, crypto: webcrypto, btoa,
    Response,
    Set,
    async fetch() { networkCalls += 1; throw new Error('offline'); },
  };
  vm.runInNewContext(createServiceWorker(directory), context);
  let install;
  handlers.get('install')({ waitUntil(promise) { install = promise; } });
  await install;
  assert.ok(cacheEntries.has('/index.html'));

  const request = (path, method = 'GET', mode = 'navigate') => {
    let result;
    handlers.get('fetch')({
      request: { url: `https://app.example${path}`, method, mode },
      respondWith(promise) { result = promise; },
    });
    return result;
  };
  assert.equal((await request('/dashboard')).body, '<main>EVO APP</main>');
  const check = async () => {
    let response, done;
    handlers.get('message')({
      data: { type: 'EVO_SHELL_CHECK' },
      ports: [{ postMessage(data) { response = data.ready; } }],
      waitUntil(promise) { done = promise; },
    });
    await done;
    return response;
  };
  assert.equal(await check(), true);
  cacheEntries.delete('/manifest.json');
  assert.equal(await check(), false);
  assert.equal(networkCalls, 1);
  assert.equal(request('/api/firmware/releases'), undefined);
  assert.equal(request('/api/stm32-firmware/download', 'POST'), undefined);
  assert.equal(request('/other-page'), undefined);
  assert.equal((await request('/assets/index-abc.js', 'GET', 'same-origin')).body, 'console.log("ULSA")');
}));

test('offline navigation unwraps a redirected shell and preserves its body and headers', () => fixture(async (directory) => {
  const handlers = new Map();
  const origin = 'https://app.example';
  const html = readFileSync(join(directory, 'index.html'));
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
    'Referrer-Policy': 'strict-origin',
  });
  let calls = 0;
  const cache = {
    async match(path) {
      assert.equal(path, '/index.html');
      const response = new Response(html, { status: 200, statusText: 'OK', headers });
      return Object.defineProperty(response, 'redirected', { value: true });
    },
  };
  vm.runInNewContext(createServiceWorker(directory), {
    self: { location: { origin }, addEventListener(type, handler) { handlers.set(type, handler); } },
    caches: { async open() { return cache; } },
    URL, Response, Set,
    async fetch() { calls += 1; throw new Error('offline'); },
  });
  for (const path of ['/', '/dashboard']) {
    let reply;
    handlers.get('fetch')({
      request: { url: origin + path, method: 'GET', mode: 'navigate' },
      respondWith(promise) { reply = promise; },
    });
    const response = await reply;
    assert.equal(response.redirected, false);
    assert.equal(response.status, 200);
    assert.equal(response.statusText, 'OK');
    assert.deepEqual([...response.headers], [...headers]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), html);
  }
  assert.equal(calls, 2);
}));

test('an interrupted upgrade retains the active shell until successful activation', async () => fixture(async (directory) => {
  const stores = new Map([['other-app', new Map()]]);
  let interrupt = false;
  const register = () => {
    const handlers = new Map();
    vm.runInNewContext(createServiceWorker(directory), {
      self: {
        location: { origin: 'https://app.example' },
        addEventListener(type, callback) { handlers.set(type, callback); },
      },
      caches: {
        async keys() { return [...stores.keys()]; },
        async delete(key) { return stores.delete(key); },
        async open(key) {
          if (!stores.has(key)) stores.set(key, new Map());
          const store = stores.get(key);
          return {
            async addAll(urls) {
              if (interrupt) throw new Error('interrupted');
              for (const [url, body] of checkedEntries(directory, urls)) store.set(url, body);
            },
            async match(path) { return store.get(path); },
          };
        },
      },
      URL, Request, Response, Set,
      async fetch() { throw new Error('offline'); },
    });
    return async (type) => {
      let result;
      handlers.get(type)({
        request: { url: 'https://app.example/dashboard', method: 'GET', mode: 'navigate' },
        waitUntil(promise) { result = promise; },
        respondWith(promise) { result = promise; },
      });
      assert.ok(result);
      return result;
    };
  };
  const current = register();
  await current('install');
  await current('activate');
  const originalKeys = [...stores.keys()];
  writeFileSync(join(directory, 'index.html'), '<main>Updated</main>');
  interrupt = true;
  await assert.rejects(register()('install'), /interrupted/);
  assert.deepEqual([...stores.keys()], originalKeys);
  assert.equal(await current('fetch'), '<main>EVO APP</main>');
  interrupt = false;
  const update = register();
  await update('install');
  assert.equal(await current('fetch'), '<main>EVO APP</main>');
  await update('activate');
  assert.equal(await update('fetch'), '<main>Updated</main>');
  assert.ok(stores.has('other-app'));
  assert.equal(stores.size, 2);
}));

test('an older tab serves only exact versioned scripts and styles from another EVO shell', () => fixture(async (directory) => {
  const handlers = new Map();
  const lookups = [];
  vm.runInNewContext(createServiceWorker(directory), {
    self: {
      location: { origin: 'https://app.example' },
      addEventListener(type, callback) { handlers.set(type, callback); },
    },
    caches: {
      async keys() { return ['another-app', 'ulsa-evo-shell-new']; },
      async match(request, { cacheName }) {
        lookups.push(cacheName);
        return request.url.includes('drawer-') ? 'cached' : undefined;
      },
    },
    URL, Response, Set,
    async fetch() { return 'network'; },
  });
  const get = (path) => {
    let response;
    handlers.get('fetch')({
      request: { url: new URL(path, 'https://app.example').href, method: 'GET', mode: 'cors' },
      respondWith(value) { response = value; },
    });
    return response;
  };
  for (const path of ['/assets/plain.js', '/assets/drawer-12345678.js?x=1', '/api/drawer-12345678.js',
    'https://other.example/assets/drawer-12345678.js', '/assets/drawer-12345678.bin']) {
    assert.equal(get(path), undefined);
  }
  assert.equal(await get('/assets/drawer-12345678.js'), 'cached');
  assert.equal(await get('/assets/drawer-12345678.css'), 'cached');
  assert.equal(await get('/assets/other-12345678.js'), 'network');
  assert.deepEqual(lookups, Array(3).fill('ulsa-evo-shell-new'));
}));

test('only unused standalone artwork is omitted; referenced logos remain offline', () => fixture((directory) => {
  for (const name of ['app-logo-ios-512.png', 'app-logo-web-512.png', 'other.png']) {
    writeFileSync(join(directory, 'assets', name), 'test');
  }
  const initial = createServiceWorker(directory);
  assert.doesNotMatch(initial, /app-logo-/);
  assert.match(initial, /other.png/);
  writeFileSync(join(directory, 'assets', 'index-abc.js'), 'const logo = "/assets/app-logo-web-512.png";');
  const changed = createServiceWorker(directory);
  assert.match(changed, /app-logo-web-512.png/);
  assert.doesNotMatch(changed, /app-logo-ios-512.png/);
}));

test('200 HTML is rejected by integrity; ordinary cache misses repair only exact responses', () => fixture(async directory => {
  writeFileSync(join(directory, 'assets/style-01234567.css'), '.evo{}');
  const source = createServiceWorker(directory);
  const handlers = new Map(), entries = new Map(), removed = [];
  const script = '/assets/index-abc.js', style = '/assets/style-01234567.css';
  const stored = name => readFileSync(join(directory, name.slice(1)), 'utf8');
  const origin = 'https://app.example';
  const pathOf = request => typeof request === 'string' ? request : new URL(request.url).pathname;
  let installBad = true, online = false, wrong = false, quota = false, calls = 0;
  const cache = {
    async keys() { return [...entries.keys()].map(p => ({ url: new URL(p, origin).href })); },
    async addAll(requests) {
      const pending = requests.map(request => {
        const p = pathOf(request);
        const data = stored(installBad && p === script ? '/index.html' : p);
        if (request.integrity !== 'sha256-' + createHash('sha256').update(data).digest('base64')) {
          throw new Error('integrity mismatch');
        }
        return [p, data];
      });
      for (const [p, data] of pending) entries.set(p, data);
    },
    async match(request) {
      const p = pathOf(request);
      return entries.has(p) ? new Response(entries.get(p)) : undefined;
    },
    async put(request, response) {
      if (quota) throw new Error('quota');
      entries.set(pathOf(request), await response.text());
    },
  };
  vm.runInNewContext(source, {
    self: { location: { origin }, addEventListener(t, h) { handlers.set(t, h); } },
    caches: { open: async () => cache, delete: async key => removed.push(key) },
    URL, Request, Response, Set, crypto: webcrypto, btoa,
    async fetch(request) {
      calls++;
      if (!online) throw new Error('offline');
      return new Response(wrong ? '<html>not an asset</html>' : stored(request.mode === 'navigate' ? '/index.html' : pathOf(request)));
    },
  });
  const fire = async (type, extra = {}) => {
    let work;
    handlers.get(type)({ ...extra, waitUntil(p) { work = p; }, respondWith(p) { work = p; } });
    return work;
  };
  const ready = async () => {
    let answer;
    await fire('message', { data: { type: 'EVO_SHELL_CHECK' }, ports: [{ postMessage({ ready }) { answer = ready; } }] });
    return answer;
  };
  const request = (path, mode = 'cors') => fire('fetch', { request: { url: origin + path, method: 'GET', mode } });
  await assert.rejects(fire('install'), /integrity mismatch/);
  assert.equal(removed.length, 1);
  assert.equal(entries.size, 0);
  installBad = false;
  await fire('install');
  assert.equal(await ready(), true);
  entries.set(style, '<html>wrong response</html>');
  assert.equal(await ready(), false);
  entries.delete(style);
  await assert.rejects(request(style), /offline/);
  assert.equal(calls, 1);
  online = true;
  wrong = true;
  await request(style);
  assert.equal(entries.has(style), false);
  assert.equal(await ready(), false);
  wrong = false;
  await request(style + '?variant=1');
  assert.equal(entries.has(style), false);
  quota = true;
  assert.equal(await (await request(style)).text(), stored(style));
  assert.equal(entries.has(style), false);
  quota = false;
  assert.equal(await (await request(style)).text(), stored(style));
  assert.equal(await ready(), true);
  assert.equal(calls, 5);
  entries.delete('/index.html');
  wrong = true;
  await request('/dashboard', 'navigate');
  assert.equal(entries.has('/index.html'), false);
  wrong = false;
  await request('/dashboard', 'navigate');
  assert.equal(await ready(), true);
  online = false;
  assert.equal(await (await request('/dashboard', 'navigate')).text(), stored('/index.html'));
  assert.equal(await (await request(style)).text(), stored(style));
  assert.equal(calls, 8);
}));
