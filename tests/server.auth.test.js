import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { RennariServer } from '../src/server.js';
import { encodeFrame, decodeFrame } from '../src/protocol.js';

// Fake token for tests only (32+ valid characters).
const TOKEN = 'test-app-token-xxxxxxxxxxxxxxxxxxxxxxxx';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const silent = { info() {}, warn() {}, error() {}, debug() {} };

async function start(opts = {}) {
  const server = new RennariServer({ appToken: TOKEN, logger: silent, ...opts });
  server.on('echo', (_ctx, d) => d);
  const http = createServer();
  server.attach(http);
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${http.address().port}/ws`;
  const stop = async () => {
    server.close();
    http.closeAllConnections?.();
    await new Promise((r) => http.close(r));
  };
  return { server, url, stop };
}

function open(url, headers) {
  const ws = new WebSocket(url, { headers });
  const frames = [];
  const waiters = [];
  ws.on('message', (data) => {
    const f = decodeFrame(new Uint8Array(data));
    if (!f) return;
    const w = waiters.shift();
    if (w) w(f); else frames.push(f);
  });
  const closed = new Promise((res) => {
    ws.on('close', (code, reason) => res({ code, reason: reason.toString() }));
  });
  const next = (ms = 1000) => {
    if (frames.length) return Promise.resolve(frames.shift());
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout waiting for frame')), ms);
      waiters.push((f) => { clearTimeout(t); res(f); });
    });
  };

  const send = (event, payload, opts) => {
    const bytes = encodeFrame(event, payload, opts);
    if (ws.readyState === WebSocket.OPEN) ws.send(bytes);
    else if (ws.readyState === WebSocket.CONNECTING) ws.once('open', () => ws.send(bytes));
  };

  ws.on('error', () => {});
  return { ws, frames, closed, next, send };
}

const appHeader = { 'X-Rennari-App-Token': TOKEN };

// --- construction ---------------------------------------------------

test('attach requires a valid appToken', () => {
  assert.throws(() => new RennariServer({ logger: silent }).attach(createServer()), /appToken/);
  assert.throws(
    () => new RennariServer({ appToken: 'short', logger: silent }).attach(createServer()),
    /appToken/,
  );
});

test('attach allows missing appToken in mock mode', () => {
  assert.doesNotThrow(() => new RennariServer({ mock: true, logger: silent }).attach(createServer()));
});

// --- layer 1: header --------------------------------------------------

test('header token is accepted', async () => {
  const s = await start();
  try {
    const c = open(s.url, appHeader);
    c.send('echo', { text: 'hi' });
    assert.deepEqual(await c.next(), { e: 'reply', d: { text: 'hi' } });
    c.ws.close();
  } finally { await s.stop(); }
});

test('wrong header token closes with 4001', async () => {
  const s = await start();
  try {
    const c = open(s.url, { 'X-Rennari-App-Token': 'wrong-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' });
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('malformed header token closes with 4001', async () => {
  const s = await start();
  try {
    const c = open(s.url, { 'X-Rennari-App-Token': 'short' });
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

// --- layer 1: first message -------------------------------------------

test('auth frame with the app token is accepted', async () => {
  const s = await start();
  try {
    const c = open(s.url);
    c.send('auth', { app_token: TOKEN });
    c.send('echo', { text: 'hi' });
    assert.deepEqual(await c.next(), { e: 'reply', d: { text: 'hi' } });
    c.ws.close();
  } finally { await s.stop(); }
});

test('auth frame with a wrong app token closes with 4001', async () => {
  const s = await start();
  try {
    const c = open(s.url);
    c.send('auth', { app_token: 'wrong-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' });
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('auth frame without an app token closes with 4001', async () => {
  const s = await start();
  try {
    const c = open(s.url);
    c.send('auth', {});
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('a first frame that is not auth closes with 4001', async () => {
  const s = await start();
  try {
    const c = open(s.url);
    c.send('echo', { text: 'hi' });
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('no first frame closes with 4001 auth_timeout', async () => {
  const s = await start({ authTimeout: 100 });
  try {
    const c = open(s.url);
    assert.deepEqual(await c.closed, { code: 4001, reason: 'auth_timeout' });
  } finally { await s.stop(); }
});

test('nothing is sent before authentication', async () => {
  const s = await start({ recovery: true, authTimeout: 1000 });
  try {
    const c = open(s.url);
    await sleep(150);
    assert.equal(c.frames.length, 0);
    c.ws.close();
  } finally { await s.stop(); }
});

test('an auth frame after the gate is ignored', async () => {
  const s = await start();
  try {
    const c = open(s.url, appHeader);
    c.send('auth', { app_token: TOKEN });
    c.send('echo', { text: 'still here' });
    assert.deepEqual(await c.next(), { e: 'reply', d: { text: 'still here' } });
    c.ws.close();
  } finally { await s.stop(); }
});

// --- layer 2: authCb ---------------------------------------------------

test('authCb gets the bearer from the header', async () => {
  let seen = null;
  const s = await start({
    authCb: (req, info) => { seen = info; return info.token === 'user-secret' ? { id: 'u1' } : null; },
  });
  try {
    const c = open(s.url, { ...appHeader, Authorization: 'Bearer user-secret' });
    c.send('echo', { ok: 1 });
    assert.deepEqual(await c.next(), { e: 'reply', d: { ok: 1 } });
    assert.equal(seen.token, 'user-secret');
    c.ws.close();
  } finally { await s.stop(); }
});

test('authCb gets token and auth fields from the auth frame without app_token', async () => {
  let seen = null;
  const s = await start({
    authCb: (req, info) => { seen = info; return info.token === 'user-secret' ? { id: 'u1' } : null; },
  });
  try {
    const c = open(s.url);
    c.send('auth', { app_token: TOKEN, token: 'user-secret', extra: 7 });
    c.send('echo', { ok: 1 });
    assert.deepEqual(await c.next(), { e: 'reply', d: { ok: 1 } });
    assert.equal(seen.token, 'user-secret');
    assert.equal(seen.auth.extra, 7);
    assert.equal('app_token' in seen.auth, false);
    c.ws.close();
  } finally { await s.stop(); }
});

test('authCb rejection closes with 4001', async () => {
  const s = await start({ authCb: () => null });
  try {
    const c = open(s.url);
    c.send('auth', { app_token: TOKEN, token: 'nope' });
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('authCb that throws closes with 4001', async () => {
  const s = await start({ authCb: () => { throw new Error('db down'); } });
  try {
    const c = open(s.url, appHeader);
    assert.equal((await c.closed).code, 4001);
  } finally { await s.stop(); }
});

test('frames sent during async authCb are not lost', async () => {
  const s = await start({
    authCb: async () => { await sleep(60); return { id: 'u1' }; },
  });
  try {
    const c = open(s.url);
    c.send('auth', { app_token: TOKEN });
    c.send('echo', { n: 1 });
    c.send('echo', { n: 2 });
    assert.deepEqual((await c.next()).d, { n: 1 });
    assert.deepEqual((await c.next()).d, { n: 2 });
    c.ws.close();
  } finally { await s.stop(); }
});

// --- origin -------------------------------------------------------------

test('a disallowed origin is rejected with 403', async () => {
  const s = await start({ allowedOrigins: ['http://localhost:5173'] });
  try {
    const ws = new WebSocket(s.url, { headers: { Origin: 'http://evil.example' } });
    const status = await new Promise((resolve) => {
      ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode); });
      ws.on('error', () => {});
    });
    assert.equal(status, 403);
  } finally { await s.stop(); }
});

test('an allowed origin can authenticate with a first-message auth', async () => {
  const s = await start({ allowedOrigins: ['http://localhost:5173'] });
  try {
    const c = open(s.url, { Origin: 'http://localhost:5173' });
    c.send('auth', { app_token: TOKEN });
    c.send('echo', { ok: 1 });
    assert.deepEqual(await c.next(), { e: 'reply', d: { ok: 1 } });
    c.ws.close();
  } finally { await s.stop(); }
});

// --- recovery ------------------------------------------------------------

test('resume works for the same identity and fails for another', async () => {
  const s = await start({
    recovery: true,
    authCb: (req) => ({ id: req.headers.authorization.slice(7) }),
  });
  try {
    const a1 = open(s.url, { ...appHeader, Authorization: 'Bearer alice' });
    const sid = (await a1.next()).d.id;
    a1.ws.close();
    await a1.closed;
    await sleep(50);

    const bob = open(s.url, { ...appHeader, Authorization: 'Bearer bob' });
    await bob.next();
    bob.send('rennari_resume', { session_id: sid, offset: 0 });
    assert.equal((await bob.next()).e, 'rennari_resume_failed');
    bob.ws.close();

    const a2 = open(s.url, { ...appHeader, Authorization: 'Bearer alice' });
    await a2.next();
    a2.send('rennari_resume', { session_id: sid, offset: 0 });
    assert.equal((await a2.next()).e, 'rennari_resumed');
    a2.ws.close();
  } finally { await s.stop(); }
});
