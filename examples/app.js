import http from 'node:http';
import { RennariServer } from '../src/server.js';

const TOKENS = {
  'alice-token': { id: 'alice', userId: 1, name: 'alice' },
  'bob-token':   { id: 'bob',   userId: 2, name: 'bob'   },
};

const server = new RennariServer({
  mock: false,
  recovery: true,
  authCb: async (req) => {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    return TOKENS[token] ?? null;
  },
});

server.onConnect(({ id }, identity) => {
  console.log(`connected ${identity.id} (conn ${id})`);
});

server.onDisconnect(({ id }, identity) => {
  console.log(`disconnected ${identity.id} (conn ${id})`);
});

server.on('chat', (ctx, p) => {
  ctx.join(p.room);
  ctx.broadcastToRoom(p.room, 'chat', {
    room: p.room,
    from: 'server',
    text: p.text ?? '',
  });
});

server.on('ping', (ctx, p) => {
  ctx.sendToSelf('pong', { got: p });
});

server.on('whoami', (ctx) => {
  return { userId: 1, name: 'alice' };
});

const httpServer = http.createServer();
server.attach(httpServer);

const PORT = Number(process.env.PORT) || 3000;
httpServer.listen(PORT, '127.0.0.1', () => {
  console.log(`listening on http://127.0.0.1:${PORT}/ws`);
});
