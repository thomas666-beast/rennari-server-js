import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { RennariServer } from '../src/server.js';

let Rennari;
try {
  ({ Rennari } = await import('../../rennari-client-js/src/rennari.js'));
} catch (_e) {
  // client repo not present
}

const skip = !Rennari;

function startServer() {
  const server = new RennariServer({
    mock: true,
    recovery: true,
  });
  server.on('echo', (ctx, p) => { ctx.sendToSelf('echo_back', p); });
  server.on('join', (ctx, p) => { ctx.join(p.room); });
  server.on('chat', (ctx, p) => { ctx.broadcastToRoom(p.room, 'chat', p); });
  const chat = server.namespace('/chat');
  chat.on('hello', (ctx, p) => {
    ctx.sendToSelf('hello_back', { from: '/chat', got: p });
  });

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

test('client-js echo', { skip }, async () => {
  const srv = await startServer();
  const client = new Rennari(`ws://127.0.0.1:${srv.port}/ws`);
  await client.connect();
  const got = new Promise((r) => client.on('echo_back', r));
  client.emit('echo', { text: 'hi' });
  const payload = await got;
  assert.deepEqual(payload, { text: 'hi' });
  client.disconnect();
  await srv.close();
});

test('client-js emitWithAck', { skip }, async () => {
  const srv = await startServer();
  const client = new Rennari(`ws://127.0.0.1:${srv.port}/ws`, { ackTimeout: 2000 });
  await client.connect();
  const ack = await client.emitWithAck('echo', { n: 1 });
  assert.ok(ack.id > 0);
  client.disconnect();
  await srv.close();
});

test('client-js namespace', { skip }, async () => {
  const srv = await startServer();
  const client = new Rennari(`ws://127.0.0.1:${srv.port}/ws`);
  const chat = client.of('/chat');
  await client.connect();
  await new Promise((r) => setTimeout(r, 100));
  const got = new Promise((r) => chat.on('hello_back', r));
  chat.emit('hello', { n: 1 });
  const payload = await got;
  assert.deepEqual(payload, { from: '/chat', got: { n: 1 } });
  client.disconnect();
  await srv.close();
});

test('client-js room broadcast', { skip }, async () => {
  const srv = await startServer();
  const a = new Rennari(`ws://127.0.0.1:${srv.port}/ws`);
  const b = new Rennari(`ws://127.0.0.1:${srv.port}/ws`);
  await a.connect();
  await b.connect();
  const ma = new Promise((r) => a.on('chat', r));
  const mb = new Promise((r) => b.on('chat', r));
  a.emit('join', { room: 'lobby' });
  b.emit('join', { room: 'lobby' });
  await new Promise((r) => setTimeout(r, 100));
  a.emit('chat', { room: 'lobby', text: 'hi' });
  const [pa, pb] = await Promise.all([ma, mb]);
  assert.equal(pa.text, 'hi');
  assert.equal(pb.text, 'hi');
  a.disconnect(); b.disconnect();
  await srv.close();
});

test('client-js recovery', { skip }, async () => {
  const srv = await startServer();
  const client = new Rennari(`ws://127.0.0.1:${srv.port}/ws`, {
    reconnectionDelay: 50,
    reconnectionDelayMax: 100,
    reconnectionJitter: 0,
    reconnectionAttempts: 5,
  });
  await client.connect();
  await new Promise((r) => setTimeout(r, 100));
  const firstSession = client.sessionId;
  assert.ok(firstSession);

  client._transport.close(1006, 'simulate');
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(client.connected, true);
  assert.equal(client.sessionId, firstSession);
  client.disconnect();
  await srv.close();
});
