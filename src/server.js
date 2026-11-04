import { WebSocketServer } from 'ws';
import {
  encodeFrame,
  decodeFrame,
  validEventName,
} from './protocol.js';

const DEFAULT_MAX_BYTES = 64 * 1024;
const DEFAULT_RECOVERY_WINDOW = 120;

export class RennariServer {
  constructor(opts = {}) {
    this.authCb = opts.authCb ?? null;
    this.serializer = opts.serializer ?? 'msgpack';
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    this.recovery = opts.recovery ?? false;
    this.recoveryWindow = opts.recoveryWindow ?? DEFAULT_RECOVERY_WINDOW;
    this.mock = opts.mock ?? false;
    this.forceMock = opts.forceMock ?? false;
    this.logger = opts.logger ?? console;

    this._namespaces = new Map();
    this._namespaces.set('/', this._makeNamespace('/'));

    this._connections = new Map();
    this._sessions = new Map();
    this._nextId = 0;
    this._timers = new Set();

    this._connectCb = null;
    this._disconnectCb = null;
    this._errorCb = null;
  }

  namespace(name) {
    let ns = this._namespaces.get(name);
    if (!ns) {
      ns = this._makeNamespace(name);
      this._namespaces.set(name, ns);
    }
    return ns;
  }

  on(event, cb) {
    this.namespace('/').on(event, cb);
    return this;
  }

  onConnect(cb) { this._connectCb = cb; return this; }
  onDisconnect(cb) { this._disconnectCb = cb; return this; }
  onError(cb) { this._errorCb = cb; return this; }

  close() {
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    for (const conn of this._connections.values()) {
      try { conn.ws.close(1001, 'server shutting down'); } catch (_e) {}
    }
    this._connections.clear();
    this._sessions.clear();
  }

  _makeNamespace(name) {
    const handlers = new Map();
    const rooms = new Map();
    const connections = new Set();
    return {
      name, handlers, rooms, connections,
      on(event, cb) {
        if (!validEventName(event)) throw new Error(`on: invalid event name '${event}'`);
        handlers.set(event, cb);
      },
      handlerFor(event) { return handlers.get(event); },
      attach(id) { connections.add(id); },
      detach(id) {
        connections.delete(id);
        for (const [room, members] of rooms) {
          members.delete(id);
          if (members.size === 0) rooms.delete(room);
        }
      },
      join(id, room) {
        if (!room) throw new Error('join: room name required');
        if (!connections.has(id)) return;
        let m = rooms.get(room);
        if (!m) { m = new Set(); rooms.set(room, m); }
        m.add(id);
      },
      leave(id, room) {
        const m = rooms.get(room);
        if (!m) return;
        m.delete(id);
        if (m.size === 0) rooms.delete(room);
      },
      membersOf(room) {
        const m = rooms.get(room);
        return m ? [...m].sort() : [];
      },
      roomsOf(id) {
        const out = [];
        for (const [room, members] of rooms) {
          if (members.has(id)) out.push(room);
        }
        return out.sort();
      },
    };
  }

  _mockEnabled() {
    if (!this.mock) return false;
    if (process.env.NODE_ENV === 'production' && !this.forceMock) {
      throw new Error('mock mode refused in production (set forceMock to override)');
    }
    return true;
  }

  _log(level, msg) {
    if (this.logger && typeof this.logger[level] === 'function') {
      this.logger[level](msg);
    }
  }

  _fire(kind, ...args) {
    const cb = kind === 'connect' ? this._connectCb
             : kind === 'disconnect' ? this._disconnectCb
             : kind === 'error' ? this._errorCb : null;
    if (!cb) return;
    try { cb(...args); } catch (e) { this._log('error', `${kind} hook died: ${e.message}`); }
  }

  _newSessionId() {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  _sendToConnection(id, event, payload, nsp = '/') {
    const conn = this._connections.get(id);
    const serializer = this.serializer;

    if (conn && conn.ws && !conn.offline) {
      let nextOffset;
      if (this.recovery) {
        nextOffset = ++conn.offset;
        if (conn.sessionId) {
          const sess = this._sessions.get(conn.sessionId);
          if (sess) sess.offset = nextOffset;
        }
      }
      const bytes = encodeFrame(event, payload, { serializer, offset: nextOffset, namespace: nsp });
      try { conn.ws.send(bytes); }
      catch (e) { this._log('warn', `send failed: ${e.message}`); }
      return true;
    }

    if (!this.recovery) return false;
    const sess = this._sessionOf(id);
    if (!sess) return false;
    const offset = ++sess.offset;
    const bytes = encodeFrame(event, payload, { serializer, offset, namespace: nsp });
    sess.buffered.push({ offset, bytes });
    return true;
  }

  _sessionOf(id) {
    const conn = this._connections.get(id);
    if (!conn || !conn.sessionId) return null;
    return this._sessions.get(conn.sessionId) ?? null;
  }

  async _authenticate(req) {
    if (this._mockEnabled()) {
      return { id: `mock-${Math.floor(Math.random() * 1e9)}`, mock: true };
    }
    if (!this.authCb) {
      throw new Error('no authCb configured and mock disabled');
    }
    const identity = await this.authCb(req);
    return identity || null;
  }

  attach(httpServer, path = '/ws') {
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== path) return;

      this._authenticate(req)
        .then((identity) => {
          if (!identity) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
          }
          wss.handleUpgrade(req, socket, head, (ws) => {
            this._onConnection(ws, identity);
          });
        })
        .catch((e) => {
          this._log('error', `auth failed: ${e.message}`);
          socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
          socket.destroy();
        });
    });

    return wss;
  }

  _onConnection(ws, identity) {
    const id = ++this._nextId;
    const sessionId = this._newSessionId();

    this._connections.set(id, {
      ws,
      identity,
      sessionId,
      namespaces: new Set(['/']),
      offset: 0,
      offline: false,
    });

    if (this.recovery) {
      this._sessions.set(sessionId, {
        identity,
        namespaces: new Set(['/']),
        rooms: {},
        offset: 0,
        buffered: [],
        connId: id,
        offline: false,
        gen: 0,
      });
    }

    this.namespace('/').attach(id);

    if (this.recovery) {
      this._sendToConnection(id, 'rennari_session', { id: sessionId });
    }

    this._log('info', `connection opened (${identity.id ?? 'anonymous'})`);
    this._fire('connect', { id }, identity);

    ws.on('message', (bytes) => this._onMessage(id, bytes));
    ws.on('close', (code, reason) => this._onClose(id, code, reason));
    ws.on('error', (err) => this._log('warn', `ws error: ${err.message}`));
  }

  _onMessage(id, bytes) {
    const conn = this._connections.get(id);
    if (!conn) return;

    const frame = decodeFrame(new Uint8Array(bytes), {
      serializer: this.serializer,
      max_bytes: this.maxBytes,
    });
    if (!frame) {
      this._fire('error', { id }, 'bad_frame', null);
      return this._close(id, 4002, 'bad frame');
    }

    const { e: event, d: data, id: fid } = frame;

    if (event === 'rennari_resume') {
      return this._handleResume(id, data);
    }

    if (event === 'rennari_nsp') {
      const name = (data && data.name) ?? '/';
      const nsp = this._namespaces.get(name);
      if (!nsp) {
        this._fire('error', { id }, 'unknown_namespace', name);
        return this._close(id, 4005, 'unknown namespace');
      }
      nsp.attach(id);
      conn.namespaces.add(name);
      this._sendToConnection(id, 'rennari_nsp_ok', { name });
      return;
    }

    const nspName = frame.n ?? '/';
    const nsp = this._namespaces.get(nspName);
    if (!nsp || !conn.namespaces.has(nspName)) {
      this._fire('error', { id }, 'unknown_namespace', nspName);
      return this._close(id, 4005, 'unknown namespace');
    }

    const cb = nsp.handlerFor(event);
    if (!cb) {
      this._fire('error', { id }, 'unknown_event', event);
      if (this._mockEnabled()) {
        this._log('debug', `mock ignoring '${event}'`);
        return;
      }
      return this._close(id, 4003, 'unknown event');
    }

    const ctx = this._makeContext(id, nspName);
    let reply;
    try { reply = cb(ctx, data); }
    catch (err) {
      this._log('error', `handler '${event}' died: ${err.message}`);
      this._fire('error', { id }, 'handler_error', event);
      return this._close(id, 4004, 'handler error');
    }

    if (reply !== undefined) {
      this._sendToConnection(id, 'reply', reply, nspName);
    }
    if (fid !== undefined) {
      this._sendToConnection(id, 'rennari_ack', { id: fid });
    }
  }

  _handleResume(newId, data) {
    if (!this.recovery) return this._close(newId, 4006, 'recovery disabled');
    data = data ?? {};
    const sid = data.session_id ?? '';
    let offset = Number.isInteger(data.offset) ? data.offset : -1;

    const sess = this._sessions.get(sid);
    if (!sess || !sess.offline) {
      return this._sendToConnection(newId, 'rennari_resume_failed', { reason: 'unknown_session' });
    }

    const conn = this._connections.get(newId);
    this._sessions.delete(conn.sessionId);
    if (sess.connId && sess.connId !== newId) this._connections.delete(sess.connId);

    for (const nspName of sess.namespaces) {
      const nsp = this._namespaces.get(nspName);
      if (nsp) { nsp.attach(newId); conn.namespaces.add(nspName); }
    }
    for (const [nspName, roomList] of Object.entries(sess.rooms)) {
      const nsp = this._namespaces.get(nspName);
      if (!nsp) continue;
      for (const room of roomList) nsp.join(newId, room);
    }

    for (const entry of sess.buffered) {
      if (entry.offset > offset) {
        try { conn.ws.send(entry.bytes); }
        catch (e) { this._log('warn', `replay failed: ${e.message}`); }
      }
    }

    conn.sessionId = sid;
    conn.offset = sess.offset;
    sess.buffered = [];
    sess.connId = newId;
    sess.offline = false;
    sess.gen++;

    this._sendToConnection(newId, 'rennari_resumed', {
      offset: sess.offset,
      session_id: sid,
    });
  }

  _onClose(id, code, reason) {
    const conn = this._connections.get(id);
    if (!conn) return;

    this._log('info', `connection closed (${conn.identity.id ?? 'anonymous'})`);

    const roomsByNsp = {};
    for (const nspName of conn.namespaces) {
      const nsp = this._namespaces.get(nspName);
      if (!nsp) continue;
      const rooms = nsp.roomsOf(id);
      if (rooms.length) roomsByNsp[nspName] = rooms;
    }

    for (const nspName of conn.namespaces) {
      const nsp = this._namespaces.get(nspName);
      if (nsp) nsp.detach(id);
    }

    const sid = conn.sessionId;
    const sess = this.recovery && sid ? this._sessions.get(sid) : null;

    if (sess) {
      sess.namespaces = new Set(conn.namespaces);
      sess.rooms = roomsByNsp;
      sess.connId = id;
      sess.offline = true;
      conn.offline = true;
      const gen = ++sess.gen;

      const timer = setTimeout(() => {
        this._timers.delete(timer);
        const cur = this._sessions.get(sid);
        if (!cur || !cur.offline || cur.gen !== gen) return;
        this._connections.delete(cur.connId);
        this._sessions.delete(sid);
      }, this.recoveryWindow * 1000);
      this._timers.add(timer);
    } else {
      this._connections.delete(id);
    }

    this._fire('disconnect', { id }, conn.identity);
  }

  _close(id, code, reason) {
    const conn = this._connections.get(id);
    if (!conn || !conn.ws) return;
    try { conn.ws.close(code, reason); }
    catch (_e) { /* already closing */ }
  }

  _makeContext(id, nspName) {
    const self = this;
    return {
      id,
      namespace: nspName,
      join(room) { self.namespace(nspName).join(id, room); return this; },
      leave(room) { self.namespace(nspName).leave(id, room); return this; },
      membersOf(room) { return self.namespace(nspName).membersOf(room); },
      rooms() { return self.namespace(nspName).roomsOf(id); },
      sendToSelf(event, payload) { return self._sendToConnection(id, event, payload, nspName); },
      sendTo(toId, event, payload) { return self._sendToConnection(toId, event, payload, nspName); },
      broadcast(event, payload) {
        let n = 0;
        for (const memberId of self.namespace(nspName).connections) {
          if (self._sendToConnection(memberId, event, payload, nspName)) n++;
        }
        return n;
      },
      broadcastToRoom(room, event, payload) {
        let n = 0;
        for (const memberId of self.namespace(nspName).membersOf(room)) {
          if (self._sendToConnection(memberId, event, payload, nspName)) n++;
        }
        return n;
      },
    };
  }
}
