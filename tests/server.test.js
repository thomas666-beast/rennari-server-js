import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { RennariServer } from '../src/server.js';
import { encodeFrame, decodeFrame } from '../src/protocol.js';

function startServer(opts = {}, setup = () => {}) {
  const server = new RennariServer(opts);
  setup(server);
  const httpServer = http.createServer();
  server.attach(httpServer);
  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const port = httpServer.address().port;
      resolve({
        port,
        server,
        close: () => new Promise((r) => {
          server.close();
          httpServer.close(r);
        }),
      });
    });
  });
}

function connect(port, path = '/ws') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    ws.binaryType = 'arraybuffer';
    const frames = [];
    ws.on('message', (data) => {
      const frame = decodeFrame(new Uint8Array(data));
      if (frame) frames.push(frame);
    });
    ws.on('open', () => resolve({ ws, frames }));
    ws.on('error', reject);
  });
}

async function waitFor(frames, pred, timeout = 1000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const f of frames) if (pred(f)) return f;
    await new Promise((r) => setTimeout(r, 10));
  }
  return null;
}

test('connect and echo', async () => {
  const srv = await startServer({ mock: true }, (s) => {
    s.on('echo', (ctx, payload) => { ctx.sendToSelf('echo_back', payload); });
  });
  const { ws, frames } = await connect(srv.port);
  ws.send(encodeFrame('echo', { text: 'hi' }));
  const back = await waitFor(frames, (f) => f.e === 'echo_back');
  assert.deepEqual(back.d, { text: 'hi' });
  ws.close();
  await srv.close();
});

test('room broadcast reaches both', async () => {
  const srv = await startServer({ mock: true }, (s) => {
    s.on('join', (ctx, p) => { ctx.join(p.room); });
    s.on('chat', (ctx, p) => { ctx.broadcastToRoom(p.room, 'chat', p); });
  });
  const a = await connect(srv.port);
  const b = await connect(srv.port);
  a.ws.send(encodeFrame('join', { room: 'lobby' }));
  b.ws.send(encodeFrame('join', { room: 'lobby' }));
  await new Promise((r) => setTimeout(r, 50));
  a.ws.send(encodeFrame('chat', { room: 'lobby', text: 'hi' }));
  const ma = await waitFor(a.frames, (f) => f.e === 'chat');
  const mb = await waitFor(b.frames, (f) => f.e === 'chat');
  assert.equal(ma.d.text, 'hi');
  assert.equal(mb.d.text, 'hi');
  a.ws.close(); b.ws.close();
  await srv.close();
});

test('namespace dispatch', async () => {
  const srv = await startServer({ mock: true }, (s) => {
    s.namespace('/chat').on('hello', (ctx, p) => {
      ctx.sendToSelf('hello_back', { from: ctx.namespace, got: p });
    });
  });
  const { ws, frames } = await connect(srv.port);
  ws.send(encodeFrame('rennari_nsp', { name: '/chat' }));
  await waitFor(frames, (f) => f.e === 'rennari_nsp_ok');
  ws.send(encodeFrame('hello', { n: 1 }, { namespace: '/chat' }));
  const back = await waitFor(frames, (f) => f.e === 'hello_back');
  assert.deepEqual(back.d, { from: '/chat', got: { n: 1 } });
  assert.equal(back.n, '/chat');
  ws.close();
  await srv.close();
});

test('ack after handler success', async () => {
  const srv = await startServer({ mock: true }, (s) => {
    s.on('ping', () => {});
  });
  const { ws, frames } = await connect(srv.port);
  ws.send(encodeFrame('ping', {}, { id: 7 }));
  const ack = await waitFor(frames, (f) => f.e === 'rennari_ack');
  assert.deepEqual(ack.d, { id: 7 });
  ws.close();
  await srv.close();
});

test('bad frame closes 4002', async () => {
  const srv = await startServer({ mock: true });
  const { ws } = await connect(srv.port);
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.send(Buffer.from([0xff, 0xff, 0xff]));
  assert.equal(await closed, 4002);
  await srv.close();
});

test('unknown event closes 4003', async () => {
  const srv = await startServer({ mock: false }, (s) => {
    s.authCb = () => ({ id: 'u1' });
  });
  const { ws } = await connect(srv.port);
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.send(encodeFrame('nosuch', {}));
  assert.equal(await closed, 4003);
  await srv.close();
});

test('auth rejection returns 401', async () => {
  const srv = await startServer({ mock: false }, (s) => {
    s.authCb = () => null;
  });
  await assert.rejects(connect(srv.port));
  await srv.close();
});

test('recovery preserves session across reconnect', async () => {
  const srv = await startServer({ mock: true, recovery: true }, (s) => {
    s.on('echo', (ctx, p) => { ctx.sendToSelf('echo_back', p); });
  });

  const first = await connect(srv.port);
  const sess = await waitFor(first.frames, (f) => f.e === 'rennari_session');
  const sid = sess.d.id;
  const off = sess.o;
  first.ws.close();
  await new Promise((r) => setTimeout(r, 50));

  const second = await connect(srv.port);
  second.ws.send(encodeFrame('rennari_resume', { session_id: sid, offset: off }));
  const resumed = await waitFor(second.frames, (f) => f.e === 'rennari_resumed');
  assert.equal(resumed.d.session_id, sid);

  second.ws.close();
  await srv.close();
});
