# rennari-server-js

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A **Node.js server** for the Rennari WebSocket protocol. It is wire-compatible with the Perl server `Mojo::Rennari::Server` and with the JavaScript client [rennari-client-js](https://github.com/thomas666-beast/rennari-client-js).

It is a small, secure event layer on top of WebSocket:

- custom events, with an automatic `reply` when a handler returns a value
- rooms and namespaces
- acknowledgements
- connection state recovery (a client can resume a dropped session and receive what it missed)
- two authentication layers: a shared app token, then your own user check
- MessagePack or JSON frames
- no build step and no Socket.IO compatibility layer

**Repository:** <https://github.com/thomas666-beast/rennari-server-js>

> **Browsers must use JSON.** If any browser connects to this server, set `SERIALIZER: 'json'` in `config.js` and use `serializer: 'json'` in the browser client. A server uses **one serializer for every connection**, so all clients of that server (Node, Perl, browsers) must then use JSON. See [Browsers](#browsers).

---

## Table of contents

1. [Install](#install)
2. [Quick start](#quick-start)
3. [Configuration file](#configuration-file)
4. [Authentication](#authentication)
5. [Browsers](#browsers)
6. [Events and handlers](#events-and-handlers)
7. [The ctx object](#the-ctx-object)
8. [Rooms](#rooms)
9. [Namespaces](#namespaces)
10. [Acknowledgements](#acknowledgements)
11. [Lifecycle hooks](#lifecycle-hooks)
12. [Recovery](#recovery)
13. [Wire protocol](#wire-protocol)
14. [Close codes](#close-codes)
15. [Options reference](#options-reference)
16. [Mock mode](#mock-mode)
17. [Security](#security)
18. [Production](#production)
19. [Project generator](#project-generator)
20. [Compatibility with Perl](#compatibility-with-perl)
21. [License](#license)

---

## Install

```sh
npm install @thomas57/rennari-server-js
```

Requires **Node.js 20 or newer**. The package is an ES module, so use `import`. Its only dependencies are `ws` and `@msgpack/msgpack`.

## Quick start

The fastest start is the generator. It writes a ready project with a private config file and a fresh random app token:

```sh
npx @thomas57/rennari-server-js --lite my-server     # one short server.js
# or: --app for one file per event area

cd my-server
npm install
npm start
```

The server listens on `ws://127.0.0.1:3000/ws`, and `GET /health` answers `{"ok":true}`.

By hand, with a config file:

```js
import { RennariServer, loadConfig } from '@thomas57/rennari-server-js';

const config = await loadConfig();                 // reads and checks config.js

const rennari = RennariServer.fromConfig(config, {
  // Runs only after the app token was accepted.
  authCb: async (req, { token }) => {
    // Validate the user's own token here. Return an identity, or null to reject.
    return { id: 'demo-user', user_id: 1, name: 'demo' };
  },
});

rennari.on('echo', (ctx, payload) => ({ message: payload.message }));

rennari.on('ping', (ctx, payload) => {
  ctx.sendToSelf('pong', { got: payload });
});

rennari.on('whoami', (ctx) => ({
  user_id: ctx.identity.user_id,
  name: ctx.identity.name,
}));

await rennari.listen(config);
```

To mount Rennari on your own HTTP server instead of using `listen()`:

```js
import http from 'node:http';

const httpServer = http.createServer(/* your site */);
rennari.attach(httpServer, '/rennari');             // path of the WebSocket endpoint
httpServer.listen(3000, '127.0.0.1');
```

## Configuration file

`loadConfig()` reads `config.js` from the folder of the script you started with `node`. You can pass another path or `URL`. It checks every value and, on a mistake, prints one clear line and exits with status 1. Pass `{ throwOnError: true }` to get a `RennariConfigError` instead, which suits tests and tools.

```js
// config.js
export default {
  TOKEN_APP: 'a-long-random-private-token-32-to-256-characters',
  HOST: '127.0.0.1',
  PORT: 3000,
  PATH: '/ws',
  SERIALIZER: 'msgpack',        // 'json' if any browser connects
  RECOVERY: false,
  ALLOWED_ORIGINS: [],
};
```

| Key | Default | Meaning |
|---|---|---|
| `TOKEN_APP` | required | App token shared with every client. 32-256 characters from `A-Za-z0-9._~-`, and not `CHANGE_ME`. |
| `HOST` | `127.0.0.1` | Address to listen on. Keep it on localhost behind a reverse proxy. |
| `PORT` | `3000` | Port, 0-65535. |
| `PATH` | `/ws` | URL path of the WebSocket endpoint, for example `/rennari`. |
| `SERIALIZER` | `msgpack` | `msgpack` or `json`. Must match every client. Browsers need `json`. |
| `RECOVERY` | `false` | Enable session recovery. |
| `ALLOWED_ORIGINS` | `[]` | Browser origins that may connect. Empty means the `Origin` header is not checked. |

Rules and behaviour:

- On Linux and macOS the file **must be private**. If group or others can read it, `loadConfig()` stops and tells you to run `chmod 600 config.js`.
- Unknown keys are kept, so your own settings can live in the same file.
- `RennariServer.fromConfig(config, extra)` builds a server from the config. Anything in `extra`, such as `authCb`, adds to or overrides the options.
- The token is read only from this file. Never put it in the URL, an environment variable or a command-line argument.
- Create a token with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.

## Authentication

Rennari checks two things, in this order.

**Layer 1: the app token.** The server compares the client's token with `TOKEN_APP` using a constant-time comparison. A client supplies it in one of two ways:

| Client | How the token arrives |
|---|---|
| Node.js, Perl, other non-browser clients | The `X-Rennari-App-Token` handshake header, holding the raw token (not `Bearer`). |
| Browsers | The first WebSocket message: an `auth` frame with `app_token` in its payload. |

- A **wrong header token** closes the connection with code `4001`.
- With **no header**, the server waits for the `auth` frame. It must be the first frame, and it must arrive within `authTimeout` (default 5000 ms), or the connection closes with `4001` and reason `auth_timeout`.
- While authentication runs, other frames are queued, up to 100. More than that closes the connection with `1008`. After a successful login the queued frames are processed in order.
- The app token is removed from the data before it reaches your code.

**Layer 2: your user check, `authCb`.** It is optional, and it runs only after layer 1 passes.

```js
authCb: async (req, { token, auth }) => {
  // req    the Node HTTP upgrade request (headers, URL, remote address)
  // token  the user's bearer token: from "Authorization: Bearer <token>" (Node clients),
  //        or the `token` field of the browser's first auth message
  // auth   every other field of the browser's auth message (empty for header logins)
  const user = await lookup(token);
  if (!user) return null;                      // null or any falsy value rejects with 4001
  return { id: String(user.id), user_id: user.id, name: user.name };
},
```

- Return an **identity object** to accept. It becomes `ctx.identity` in every handler.
- Return a falsy value to reject. If `authCb` throws, the error is logged and the client is rejected the same way.
- Without an `authCb`, the app token alone is enough and every identity is an empty object `{}`. `ctx.identity.name` will then be `undefined`.
- The app token proves a client belongs to your application. It is not a user identity. Any real user permission check belongs in `authCb`.

## Browsers

A browser differs from a Node client in four ways.

1. **JSON only.** The server uses one serializer for all connections. For browsers set `SERIALIZER: 'json'`, and make the browser client use `serializer: 'json'`. With a mismatch the first frame cannot be decoded and the connection closes with `4001`.
2. **No headers.** A browser cannot set `X-Rennari-App-Token`. It sends the app token in the first message instead.
3. **Origin check.** Browsers send an `Origin` header. Set `ALLOWED_ORIGINS` so that only your site can connect (see [Security](#security)).
4. **Visible secrets.** Anything in a web page is visible to its users. The app token only shows the client belongs to your app. Protect users with `authCb`.

With [rennari-client-js](https://github.com/thomas666-beast/rennari-client-js):

```js
import { Rennari } from '@thomas57/rennari-client-js';

const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/rennari';

const client = new Rennari(url, {
  serializer: 'json',
  auth: () => ({ app_token: appToken, token: userToken }),   // token is optional
});
await client.connect();
```

Without that client, the browser sends this first, as a JSON-encoded binary frame:

```json
{ "e": "auth", "d": { "app_token": "<TOKEN_APP>", "token": "<user token, optional>" } }
```

An `auth` frame sent after a successful login is ignored.

## Events and handlers

```js
rennari.on('echo', (ctx, payload) => ({ message: payload.message }));
```

- A handler gets `(ctx, payload)`.
- If it **returns a value** (anything except `undefined`), the server sends `{ e: 'reply', d: value }` back to the sender.
- If it returns `undefined`, there is no automatic reply. Use `ctx.sendToSelf()` for a named event instead.
- Event names are 1-64 characters from `A-Za-z0-9_.:-`. An invalid name throws when you register it.
- Registering the same event twice replaces the first handler.
- A handler that **throws** closes the connection with `4004`.
- **Handlers must be synchronous.** The server does not wait for a returned promise. Do asynchronous work outside the handler and send the result with `ctx.sendTo...` or `ctx.sendToSelf()` when it finishes, and catch your own errors.
- Always validate the payload. It is untrusted input.

An event with no handler closes the connection with `4003`, unless mock mode is on.

## The ctx object

| Member | Description |
|---|---|
| `ctx.id` | Numeric id of this connection. |
| `ctx.identity` | What `authCb` returned (`{}` without an `authCb`). |
| `ctx.namespace` | Namespace of the frame being handled. |
| `ctx.sendToSelf(event, payload)` | Send an event to this connection. |
| `ctx.sendTo(id, event, payload)` | Send to another connection by id. Returns whether it was delivered or buffered. |
| `ctx.broadcast(event, payload)` | Send to every connection in the namespace, the sender included. Returns how many. |
| `ctx.join(room)` / `ctx.leave(room)` | Join or leave a room. Both return `ctx`. |
| `ctx.broadcastToRoom(room, event, payload)` | Send to every member of a room, the sender included. Returns how many. |
| `ctx.membersOf(room)` | Sorted array of connection ids in a room. |
| `ctx.rooms()` | Sorted array of rooms this connection is in. |

## Rooms

```js
rennari.on('join', (ctx, payload) => {
  if (typeof payload?.room !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(payload.room)) {
    return { error: 'valid room required' };
  }
  // Check that this user may enter the room BEFORE joining.
  ctx.join(payload.room);
  return { joined: payload.room };
});

rennari.on('say', (ctx, payload) => {
  if (!ctx.rooms().includes(payload.room)) return { error: 'join the room first' };
  ctx.broadcastToRoom(payload.room, 'said', { room: payload.room, message: payload.message });
});
```

- Rooms are per namespace. They are created on first join and removed when the last member leaves.
- The framework does **no** room policy. It does not validate room names or check permissions, so your handlers must.

## Namespaces

```js
const chat = rennari.namespace('/chat');
chat.on('message', (ctx, payload) => {
  ctx.broadcastToRoom('lobby', 'message', payload);
});
```

- Create a namespace on the server **before** clients join it.
- A client joins by sending `rennari_nsp` with `{ name: '/chat' }`. The server answers `rennari_nsp_ok`.
- A frame for an unknown or not-joined namespace closes the connection with `4005`.
- Every frame the server sends carries its namespace in `n` (omitted for `/`), so clients route by that field.
- Names start with `/`, have at most 64 characters, and use `A-Za-z0-9_.:/-`.

## Acknowledgements

A client may attach an `id` to any event. After the handler **succeeds**, the server sends `{ e: 'rennari_ack', d: { id } }`. If the handler throws, no ack is sent and the connection closes with `4004`.

Clients retry when an ack does not arrive in time, so the same event can be delivered more than once. The framework does not deduplicate. Make handlers idempotent, or track ids yourself.

## Lifecycle hooks

```js
rennari.onConnect(({ id }, identity) => { /* a client passed authentication */ });
rennari.onDisconnect(({ id }, identity) => { /* a client left */ });
rennari.onError(({ id }, kind, detail) => { /* a protocol problem */ });
```

`kind` is one of `bad_frame`, `unknown_event`, `handler_error` or `unknown_namespace`. A hook that throws is caught and logged, and cannot break a connection. Each hook slot holds one function, so a second call replaces the first.

## Recovery

```js
RennariServer.fromConfig(config)            // with RECOVERY: true in config.js
// or
new RennariServer({ appToken, recovery: true, recoveryWindow: 120 });
```

Recovery is **off by default**. When on:

1. At login the server sends `rennari_session` with a private session id (32 hexadecimal characters from 16 random bytes).
2. Every frame sent to a client carries an increasing offset in `o`.
3. If the connection drops, the session is kept for `recoveryWindow` **seconds** (default 120). Frames that would have gone to that client are buffered.
4. On reconnect the client sends `rennari_resume` with `{ session_id, offset }`. The server replays the frames after that offset, re-attaches the namespaces and rooms, and answers `rennari_resumed`.
5. An unknown, expired or still-connected session gets `rennari_resume_failed`, and the client starts fresh.

Notes:

- **Units differ.** The server's `recoveryWindow` is in seconds. The JavaScript client's `recoveryWindow` option is in milliseconds.
- A resume is tied to the identity: the `id` field of the identity returned by `authCb` must match. **Return a unique `id` from `authCb` when you use recovery.** Without an `authCb`, every connection's identity has no `id`, and a session id is then the only protection.
- With recovery off, no frame carries `o`, no session frame is sent, and `rennari_resume` closes the connection with `4006`.
- Sessions live in memory. They are lost on restart and are not shared between server processes.

## Wire protocol

Every message is one map, sent as a binary WebSocket frame:

```text
{ e, d, id?, o?, n? }
```

| Field | Meaning |
|---|---|
| `e` | Event name, `[A-Za-z0-9_.:-]{1,64}`. Required. |
| `d` | Payload. Required. |
| `id` | Acknowledgement id, a whole number of 1-20 digits. |
| `o` | Offset for recovery, a non-negative whole number. Present only when recovery is on. |
| `n` | Namespace. Omitted for `/`. |

The serializer is MessagePack (default) or JSON (UTF-8 text inside the binary frame). Frames larger than `maxBytes` (default 64 KiB) are rejected. These names are reserved for the protocol: `auth`, `reply`, `rennari_session`, `rennari_resume`, `rennari_resumed`, `rennari_resume_failed`, `rennari_nsp`, `rennari_nsp_ok` and `rennari_ack`.

The package also exports `encodeFrame(event, payload, opts)` and `decodeFrame(bytes, opts)`, which are the same functions the server uses. `decodeFrame` returns `null` for anything invalid and never throws on untrusted input.

## Close codes

| Code | Meaning |
|---|---|
| `4001` | Unauthorized: wrong app token, serializer mismatch, `auth` frame missing or late, or rejected by `authCb`. Clients do not retry. |
| `4002` | Bad frame: not decodable, too large, or a field failed validation. |
| `4003` | Unknown event. |
| `4004` | A handler threw. |
| `4005` | Unknown or not-joined namespace. |
| `4006` | Recovery is disabled but the client sent `rennari_resume`. |
| `1008` | More than 100 frames were sent before authentication finished. |
| `1001` | The server is shutting down. |

A request from a disallowed `Origin` gets an HTTP `403 Forbidden` before any WebSocket is opened. A request to another path gets `404` if no other upgrade handler could serve it.

## Options reference

```js
new RennariServer({
  appToken,                  // layer 1; required unless mock mode is on
  authCb,                    // layer 2; async (req, { token, auth }) => identity | null
  authTimeout: 5000,         // ms to wait for the first auth frame
  allowedOrigins: null,      // array of origins; null = not checked (a warning is logged)
  serializer: 'msgpack',     // or 'json'
  maxBytes: 64 * 1024,       // largest accepted frame
  recovery: false,
  recoveryWindow: 120,       // seconds
  mock: false,
  forceMock: false,
  logger: console,           // needs info/warn/error/debug methods
});
```

| Method | Description |
|---|---|
| `RennariServer.fromConfig(config, extra)` | Build a server from a validated config. |
| `listen(config, { signals })` | Start an HTTP server with the WebSocket endpoint and `GET /health`. Resolves with the `http.Server` once listening. Stops cleanly on Ctrl-C and SIGTERM unless `signals: false`. |
| `attach(httpServer, path = '/ws')` | Add the WebSocket endpoint to your own HTTP server. Throws if `appToken` is invalid and mock mode is off. |
| `on(event, handler)` | Register an event on the default namespace. |
| `namespace(name)` | Get or create a namespace; it has its own `on()`. |
| `onConnect`, `onDisconnect`, `onError` | Lifecycle hooks. |
| `close()` | Close every connection with `1001` and stop. |

## Mock mode

```js
new RennariServer({ mock: true });
```

For development only. Mock mode skips all authentication, gives each connection an identity such as `{ id: 'mock-123456', mock: true }`, and **ignores unknown events** instead of closing the connection. It is refused when `NODE_ENV` is `production`, unless `forceMock` is also set. Do not set `forceMock` on a real server.

## Security

- **Authentication first.** Nothing is sent and no handler runs before the login succeeds. Failure closes with `4001`.
- **Constant-time comparison** of the app token.
- **Strict validation** of every frame: event name, id, offset, namespace, size. A violation closes the connection with a specific code.
- **Origin check.** Set `ALLOWED_ORIGINS` for any server that browsers can reach. Browsers always send `Origin`, while non-browser clients usually send none and are not affected. If it is empty, the server logs a warning at startup.
- **Pre-login limits.** At most 100 queued frames and a 5-second login window by default.
- **One serializer per server**, not per connection.
- **No rate limiting.** The framework does not limit frames per connection. If you expose the server publicly, add per-connection budgets in your handlers or limit at a reverse proxy.
- **Secrets stay out of URLs.** The token lives only in `config.js` (mode 600, excluded from git).

## Production

- Use **TLS** (`wss://`), usually by terminating it at a reverse proxy.
- Keep `HOST: '127.0.0.1'` and let the proxy forward to the server.
- To share one address with your website, set `PATH: '/rennari'` and forward only that path. With nginx:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

location = /rennari {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_read_timeout 1h;
}
```

- Set `ALLOWED_ORIGINS: ['https://example.com']`.
- Replace the demo identity in `authCb` with a real check.
- Rotate `TOKEN_APP` by changing it here and in every client.
- Proxies close idle connections (nginx defaults to 60 seconds). Raise the proxy timeout, as above.

## Project generator

```sh
rennari-server --lite [NAME]      # one short server.js        (default: rennari_lite)
rennari-server --app  [NAME]      # one file per event area    (default: rennari_app)
rennari-server --version
rennari-server --help
```

Run it with `npx @thomas57/rennari-server-js --lite my-server`, or `npx rennari-server --lite my-server` after installing the package. Names start with a letter and use letters, digits, `_` or `-` (up to 80 characters). Existing destinations are never replaced.

Both layouts create:

- `server.js` and `package.json`
- `config.js`: private (mode 600), with a new random app token that is never printed
- `config.example.js`: the same file with `CHANGE_ME` in place of the token, safe to commit
- `.gitignore`: excludes `config.js` and `node_modules/`
- `README.md` with run and client instructions

`--app` adds `src/events/index.js`, `src/events/system.js` (`echo`, `ping`, `whoami`) and `src/events/chat.js` (a room chat with `join`, `leave` and `say`, delivering `said`). `--lite` includes the same three basic events in `server.js`.

Copy `TOKEN_APP` from the generated `config.js` into each client's private config.

## Compatibility with Perl

The protocol is the same as `Mojo::Rennari::Server`: the same frame fields, serializers, auth layers (the `X-Rennari-App-Token` header or a first-message `auth`), namespaces, acknowledgements, recovery and close codes. The same client can talk to either server.

Related projects:

- JavaScript client: <https://github.com/thomas666-beast/rennari-client-js>
- This server: <https://github.com/thomas666-beast/rennari-server-js>

## License

[MIT](LICENSE)
