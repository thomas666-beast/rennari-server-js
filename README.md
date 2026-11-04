Rennari Server JS
=================

Node.js server for the Rennari protocol, wire-compatible with
Mojo::Rennari::Server and the JavaScript client in rennari-client-js.

Small, secure, MessagePack- or JSON-framed WebSocket event layer.
Custom events, rooms, namespaces, acknowledgements, reconnection, and
connection state recovery. No Socket.IO compatibility, no build step.

STATUS

Working. Tested against rennari-client-js. Same wire format as the Perl
server.

INSTALL

    npm install rennari-server-js

QUICK START

    import http from 'node:http';
    import { RennariServer } from 'rennari-server-js';

    const server = new RennariServer({
        authCb: async (req) => {
            const url = new URL(req.url, 'http://localhost');
            const token = url.searchParams.get('token');
            return token === 'secret' ? { id: 'user-1' } : null;
        },
    });

    server.on('chat', (ctx, payload) => {
        ctx.join(payload.room);
        ctx.broadcastToRoom(payload.room, 'chat', payload);
    });

    const httpServer = http.createServer();
    server.attach(httpServer);
    httpServer.listen(3000);

A client connects to /ws?token=secret and sends
{e: 'chat', d: {room: 'lobby', text: 'hi'}}. Every member of lobby
receives it, sender included.

CORE CONCEPTS

Frames

Every message is a map:

    { e, d, id?, o?, n? }

- e - event name, [A-Za-z0-9_.:-]{1,64}
- d - payload
- id - optional acknowledgement id
- o - optional offset, present when recovery is enabled
- n - optional namespace, omitted for /

Serialized as MessagePack by default, or JSON if configured. Binary
WebSocket frames, always.

Authentication

authCb runs during the HTTP upgrade. A falsy return sends 401 and no
socket is opened. It receives the Node HTTP request and may be async.

    new RennariServer({
        authCb: async (req) => {
            const url = new URL(req.url, 'http://localhost');
            const token = url.searchParams.get('token');
            return TOKENS[token] ?? null;
        },
    });

The identity is available in onConnect, onDisconnect, and handlers
through the connection record, but handlers do not receive it directly.
If a handler needs the identity, use onConnect to stash per-connection
state in a Map keyed by ctx.id.

Events

    server.on('smile', (ctx, payload) => {
        return { ok: 1 };
    });

If the handler returns a value, it is sent back as {e: 'reply', d: value}.

Handlers send with a custom event name to one client, everyone, or a
room:

    ctx.sendToSelf('smile_back', { ok: 1 });
    ctx.sendTo(id, 'ping', { ... });
    ctx.broadcast('system', { text: 'restart' });

Rooms

    ctx.join('lobby');
    ctx.leave('lobby');
    ctx.broadcastToRoom('lobby', 'chat', payload);
    ctx.membersOf('lobby');      // array of ids
    ctx.rooms();                 // rooms this connection is in

Rooms are per-namespace, auto-create on first join, disappear when the
last member leaves. No policy in the framework.

Namespaces

    const chat = server.namespace('/chat');
    chat.on('message', (ctx, payload) => {
        ctx.broadcastToRoom('lobby', 'message', payload);
    });

A client joins with {e: 'rennari_nsp', d: {name: '/chat'}}. The server
replies rennari_nsp_ok. Frames for a namespace the client has not joined
close the connection with code 4005.

Every frame the server sends carries the namespace in n. The client
dispatches by that field, so no connection state is involved.

Acknowledgements

A client can send an id with any event. The server replies
{e: 'rennari_ack', d: {id}} after the handler succeeds. If the handler
throws, no ack is sent and the connection closes with 4004. Duplicate
delivery is possible with retries; the framework does not deduplicate.

Lifecycle hooks

    server.onConnect(({ id }, identity) => {});
    server.onDisconnect(({ id }, identity) => {});
    server.onError(({ id }, kind, detail) => {
        // kind is 'bad_frame', 'unknown_event', 'handler_error',
        // 'unknown_namespace'
    });

Hooks that throw are caught and logged; they cannot break the connection.

Recovery

    new RennariServer({
        recovery: true,
        recoveryWindow: 120,
    });

Off by default. When enabled, the server issues a private session id at
handshake and tracks an offset on every outbound frame. If a connection
drops, its session is kept for recoveryWindow seconds with any frames
that would have been sent to it buffered. On reconnect, the client sends
{e: 'rennari_resume', d: {session_id, offset}}. The server replays missed
frames, re-attaches namespaces and rooms, and replies rennari_resumed.
A session that is unknown, expired, or still attached to a live
connection gets rennari_resume_failed.

Without recovery, no o field is present on any frame and no session
frame is sent.

Mock mode

    new RennariServer({ mock: true });

Skips authCb, synthesizes an identity, and ignores unknown events.
Refused when NODE_ENV is production, unless forceMock is set. For
development only.

CLOSE CODES

- 4002 - bad frame
- 4003 - unknown event
- 4004 - handler error
- 4005 - unknown namespace
- 4006 - recovery disabled but client sent rennari_resume

CONFIGURATION

    new RennariServer({
        authCb: async (req) => { ... },   // required in production
        serializer: 'msgpack',            // or 'json'
        maxBytes: 64 * 1024,
        recovery: false,
        recoveryWindow: 120,              // seconds
        mock: false,
        forceMock: false,
        logger: console,
    });

SECURITY

- authCb runs before the upgrade. Failed auth = 401, no socket opened.
- Frames are validated on decode: event name grammar, id format, offset
  format, namespace grammar, size limit. Any violation closes the
  connection with a specific code.
- Decoder never throws on untrusted input.
- The serializer is chosen per server, not per connection.
- mock is refused in production (NODE_ENV=production).

The framework does not implement rate limiting. If you expose the server
publicly, add per-connection frame budgets or use a reverse proxy.

CLIENT

The companion JavaScript client lives in rennari-client-js. It speaks
the same wire format: MessagePack or JSON frames, namespaces by n, acks
with id, session recovery with o and session_id.

WIRE COMPATIBILITY WITH PERL

The protocol is identical to Mojo::Rennari::Server. Fixtures from the
Perl encoder are in tests/protocol.test.js. The integration tests in
tests/with-client.test.js run the same client against this server and
against the Perl server, proving both implementations are
interchangeable.

LICENSE

MIT.
