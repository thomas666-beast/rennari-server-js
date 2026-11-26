import {
  readFileSync, openSync, writeSync, closeSync,
  mkdirSync, rmdirSync, unlinkSync, existsSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The project templates live at the bottom of this file, after a line that
// starts with "@@ name". Edit them there; no other files are needed.

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;

const USAGE = `Usage:
  rennari-server --lite [NAME]
  rennari-server --app [NAME]
  rennari-server --version
  rennari-server --help

--lite creates one short server.js (default name: rennari_lite).
--app creates a project with one file per event area
(default name: rennari_app).
Both include echo, ping/pong and whoami events for testing with clients
written in any language, and a private config.js with a fresh app token.
Existing destinations are never replaced.
`;

const COMMON = [
  { out: 'config.example.js', tpl: ['config'], mode: 0o644 },
  { out: 'config.js', tpl: ['config'], mode: 0o600, secret: true },
  { out: '.gitignore', tpl: ['gitignore'], mode: 0o644 },
];

const LAYOUTS = {
  lite: {
    run: 'node server.js',
    files: [
      { out: 'server.js', tpl: ['lite-server'], mode: 0o755 },
      { out: 'package.json', tpl: ['package'], mode: 0o644 },
      { out: 'README.md', tpl: ['readme-lite', 'readme-common'], mode: 0o644 },
      ...COMMON,
    ],
  },
  app: {
    run: 'npm start',
    files: [
      { out: 'server.js', tpl: ['app-server'], mode: 0o755 },
      { out: 'package.json', tpl: ['package'], mode: 0o644 },
      { out: 'README.md', tpl: ['readme-app', 'readme-common', 'readme-app-chat'], mode: 0o644 },
      { out: 'src/events/index.js', tpl: ['app-events-index'], mode: 0o644 },
      { out: 'src/events/system.js', tpl: ['app-events-system'], mode: 0o644 },
      { out: 'src/events/chat.js', tpl: ['app-events-chat'], mode: 0o644 },
      ...COMMON,
    ],
  },
};

const DATA_START = '\n/*' + '__DATA__\n';
const DATA_END = '\n__END__' + '*/';

function loadTemplates() {
  const src = readFileSync(SELF, 'utf8');
  const start = src.indexOf(DATA_START);
  const end = src.lastIndexOf(DATA_END);
  if (start < 0 || end < 0) throw new Error('generator templates are missing from generator.js');
  const body = src.slice(start + DATA_START.length, end + 1);
  const templates = {};
  for (const part of body.split(/^@@ /m).slice(1)) {
    const nl = part.indexOf('\n');
    templates[part.slice(0, nl).trim()] = part.slice(nl + 1);
  }
  return templates;
}

function render(templates, names, vars) {
  const text = names.map((n) => {
    if (!(n in templates)) throw new Error(`missing template '${n}'`);
    return templates[n];
  }).join('');
  return text.replace(/__(PKG_VERSION|PKG|APP_PKG|APP|TOKEN|RUN)__/g, (_m, key) => vars[key]);
}

function writeProject(root, files) {
  mkdirSync(root);
  const dirs = [root];
  const written = [];
  try {
    for (const f of files) {
      const full = join(root, f.out);
      let cur = root;
      for (const part of dirname(f.out).split('/').filter((p) => p && p !== '.')) {
        cur = join(cur, part);
        if (!existsSync(cur)) { mkdirSync(cur); dirs.push(cur); }
      }
      const fd = openSync(full, 'wx', f.mode);
      written.push(full);
      try { writeSync(fd, f.text); } finally { closeSync(fd); }
    }
  } catch (e) {
    for (const p of written.reverse()) { try { unlinkSync(p); } catch (_e) { /* best effort */ } }
    for (const d of dirs.reverse()) { try { rmdirSync(d); } catch (_e) { /* best effort */ } }
    throw e;
  }
}

export async function run(args, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  const cwd = io.cwd ?? process.cwd();
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

  if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) {
    out(USAGE);
    return 0;
  }
  if (args.length === 1 && ['--version', '-v', 'version'].includes(args[0])) {
    out(`rennari-server ${pkg.version}\n`);
    return 0;
  }

  const type = args[0] === '--lite' ? 'lite' : args[0] === '--app' ? 'app' : null;
  if (!type || args.length > 2) {
    err(USAGE);
    return 2;
  }
  const name = args[1] ?? (type === 'lite' ? 'rennari_lite' : 'rennari_app');
  if (!NAME_RE.test(name)) {
    err('rennari-server: invalid project name (start with a letter; use letters, digits, _ or -; max 80 characters)\n');
    return 2;
  }

  const layout = LAYOUTS[type];
  const templates = loadTemplates();
  const token = randomBytes(32).toString('base64url');
  const base = {
    PKG: pkg.name,
    PKG_VERSION: pkg.version,
    APP: name,
    APP_PKG: name.toLowerCase(),
    RUN: layout.run,
  };
  const files = layout.files.map((f) => ({
    ...f,
    text: render(templates, f.tpl, { ...base, TOKEN: f.secret ? token : 'CHANGE_ME' }),
  }));

  try {
    writeProject(join(cwd, name), files);
  } catch (e) {
    err(`rennari-server: ${e.code === 'EEXIST' ? `'${name}' already exists (existing destinations are never replaced)` : e.message}\n`);
    return 1;
  }

  out(
    `Created '${name}'. Next:\n` +
    `  cd ${name}\n` +
    `  npm install\n` +
    `  ${layout.run}\n` +
    `config.js holds a new random app token and is private to you (mode 600).\n` +
    `Copy TOKEN_APP from it into each client's config. It is never printed here.\n`,
  );
  return 0;
}

/*__DATA__
@@ gitignore
config.js
node_modules/
@@ config
// Rennari server configuration.
//
// config.js holds your app token, so keep it private:
//   - never commit it (.gitignore already excludes it)
//   - on Linux and macOS run: chmod 600 config.js
// Tokens are read only from this file: never from the URL, environment
// variables or command-line arguments.

export default {
  // Layer 1 authentication, shared with every client.
  // 32-256 characters from A-Za-z0-9._~-. Replace CHANGE_ME with a long random
  // value, for example:
  //   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
  TOKEN_APP: '__TOKEN__',

  HOST: '127.0.0.1',
  PORT: 3000,
  PATH: '/ws',

  // 'msgpack' (default) or 'json'. Must match the clients.
  SERIALIZER: 'msgpack',

  // Let a client resume a dropped session and receive messages it missed.
  RECOVERY: false,

  // Browser origins allowed to connect, for example ['https://chat.example.com'].
  // An empty list means the Origin header is not checked. Set it for any
  // server that browsers can reach.
  ALLOWED_ORIGINS: [],
};
@@ package
{
  "name": "__APP_PKG__",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node server.js"
  },
  "engines": {
    "node": ">=20"
  },
  "dependencies": {
    "__PKG__": "^__PKG_VERSION__"
  }
}
@@ lite-server
#!/usr/bin/env node
import { RennariServer, loadConfig } from '__PKG__';

// Reads and checks config.js (next to this file). A mistake there stops the
// server with a one-line explanation.
const config = await loadConfig();

const rennari = RennariServer.fromConfig(config, {
  // Application access (TOKEN_APP) is already checked before this runs.
  // Node clients send "Authorization: Bearer <token>", browsers put `token`
  // in their first 'auth' message.
  authCb: async (req, { token }) => {
    // USER AUTHENTICATION GOES HERE.
    // Validate `token` (or look at req) and return that user's identity,
    // or null to reject the connection.
    //
    // Demonstration identity only. Replace it before using real accounts.
    return { id: 'demo-user', user_id: 1, name: 'demo' };
  },
});

// Connection lifecycle.
rennari.onConnect((conn, identity) => console.log('connected: ' + identity.name));
rennari.onDisconnect((conn, identity) => console.log('disconnected: ' + identity.name));
rennari.onError((conn, kind) => console.warn('protocol error: ' + kind));

// Return data from a handler to send it back as an automatic 'reply' event.
rennari.on('echo', (ctx, payload) => {
  if (typeof payload?.message !== 'string') return { error: 'message required' };
  return { message: payload.message };
});

// Example: send a named event to this client. Returning nothing means
// no automatic reply.
rennari.on('ping', (ctx, payload) => {
  ctx.sendToSelf('pong', { got: payload });
});

// ctx.identity is what authCb returned for this connection.
rennari.on('whoami', (ctx) => ({
  user_id: ctx.identity.user_id,
  name: ctx.identity.name,
}));

// Add your application events here:
//
// rennari.on('your_event', (ctx, payload) => {
//   if (typeof payload?.room !== 'string') return { error: 'room required' };
//   return { ok: true };
// });

await rennari.listen(config);
@@ app-server
#!/usr/bin/env node
import { RennariServer, loadConfig } from '__PKG__';
import { registerEvents } from './src/events/index.js';

// Reads and checks config.js (next to this file). A mistake there stops the
// server with a one-line explanation.
const config = await loadConfig();

const rennari = RennariServer.fromConfig(config, {
  // Application access (TOKEN_APP) is already checked before this runs.
  // Node clients send "Authorization: Bearer <token>", browsers put `token`
  // in their first 'auth' message.
  authCb: async (req, { token }) => {
    // USER AUTHENTICATION GOES HERE.
    // Validate `token` (or look at req) and return that user's identity,
    // or null to reject the connection.
    //
    // Demonstration identity only. Replace it before using real accounts.
    return { id: 'demo-user', user_id: 1, name: 'demo' };
  },
});

registerEvents(rennari);

await rennari.listen(config);
@@ app-events-index
import { register as registerSystem } from './system.js';
import { register as registerChat } from './chat.js';

// One file per area of your application. Add yours here.
export function registerEvents(rennari) {
  registerSystem(rennari);
  registerChat(rennari);
}
@@ app-events-system
// Connection lifecycle and the basic events every client can use to test the
// connection.
export function register(rennari) {
  rennari.onConnect((conn, identity) => console.log('connected: ' + identity.name));
  rennari.onDisconnect((conn, identity) => console.log('disconnected: ' + identity.name));
  rennari.onError((conn, kind) => console.warn('protocol error: ' + kind));

  // Return data from a handler to send it back as an automatic 'reply' event.
  rennari.on('echo', (ctx, payload) => {
    if (typeof payload?.message !== 'string') return { error: 'message required' };
    return { message: payload.message };
  });

  // Send a named event to this client. Returning nothing means no automatic reply.
  rennari.on('ping', (ctx, payload) => {
    ctx.sendToSelf('pong', { got: payload });
  });

  // ctx.identity is what authCb returned for this connection.
  rennari.on('whoami', (ctx) => ({
    user_id: ctx.identity.user_id,
    name: ctx.identity.name,
  }));
}
@@ app-events-chat
// A small chat example built on rooms: join, leave and say.
const ROOM_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_MESSAGE = 1000;

const validRoom = (payload) => typeof payload?.room === 'string' && ROOM_RE.test(payload.room);

export function register(rennari) {
  rennari.on('join', (ctx, payload) => {
    if (!validRoom(payload)) return { error: 'valid room required' };
    ctx.join(payload.room);
    return { joined: payload.room };
  });

  rennari.on('leave', (ctx, payload) => {
    if (!validRoom(payload)) return { error: 'valid room required' };
    ctx.leave(payload.room);
    return { left: payload.room };
  });

  rennari.on('say', (ctx, payload) => {
    const text = payload?.message;
    if (!validRoom(payload) || typeof text !== 'string' || text.length === 0 || text.length > MAX_MESSAGE) {
      return { error: 'room and message required' };
    }
    if (!ctx.rooms().includes(payload.room)) return { error: 'join the room first' };
    ctx.broadcastToRoom(payload.room, 'said', { room: payload.room, message: text });
    return undefined;
  });
}
@@ readme-lite
# __APP__

A Rennari WebSocket server in one short file, `server.js`. Add your events with
`rennari.on(...)`.

@@ readme-app
# __APP__

A Rennari WebSocket server split into small files:

- `server.js`: loads the config and starts the server
- `src/events/system.js`: connection logging plus `echo`, `ping` and `whoami`
- `src/events/chat.js`: a small chat example; add your own files and list them in `index.js`

@@ readme-common
## Run

~~~sh
npm install
__RUN__
~~~

The server listens on `ws://127.0.0.1:3000/ws`; `GET /health` answers `{"ok":true}`.

## Test it with a client in any language

Use any Rennari client (Perl, Rust, JavaScript, ...) with the same `TOKEN_APP`
from `config.js` and the same serializer. These events are built in:

| Send | You receive |
|---|---|
| `echo` `{ "message": "hi" }` | `reply` `{ "message": "hi" }` |
| `ping` with any payload | `pong` `{ "got": <your payload> }` |
| `whoami` | `reply` `{ "user_id": 1, "name": "demo" }` |

## Configuration

All settings live in `config.js`, which the generator created with a new random
app token. `loadConfig()` reads it, checks every value and stops with a clear
message if something is wrong. The file is private (mode 600) and excluded from
git; `config.example.js` shows every option. Tokens are never read from the URL,
environment variables or command-line arguments.

| Key | Default | Meaning |
|---|---|---|
| `TOKEN_APP` | random | App token shared with clients: 32-256 characters from `A-Za-z0-9._~-` |
| `HOST`, `PORT`, `PATH` | `127.0.0.1`, `3000`, `/ws` | Where the server listens |
| `SERIALIZER` | `msgpack` | `msgpack` or `json`; must match the clients |
| `RECOVERY` | `false` | Let a client resume a dropped session |
| `ALLOWED_ORIGINS` | `[]` | Browser origins that may connect; empty means not checked |

You can add your own settings to `config.js`; they are passed through unchanged.

## How clients authenticate

- **Node and other non-browser clients** send the app token in the
  `X-Rennari-App-Token` header.
- **Browsers** cannot set headers, so they send the app token as `app_token` in
  the first `auth` message. Nothing else may be sent first.
- **Your own user check.** `authCb` in `server.js` runs after the app token is
  accepted. It currently returns a demo identity for everyone. Replace it with
  your own check of the bearer token (Node clients send `Authorization: Bearer
  <token>`; browsers put `token` in the `auth` message).
- A failed login closes the connection with code 4001, and clients do not retry.

Copy `TOKEN_APP` from `config.js` into each client's own private config.

## Before you go public

- Serve over TLS (`wss://`), for example behind a reverse proxy.
- Replace the demo identity in `authCb` with a real check.
- Set `ALLOWED_ORIGINS` if browsers connect.
- Rotate the token by changing it here and in every client.
@@ readme-app-chat

## Chat example

`join` and `leave` take `{ room }`; `say` takes `{ room, message }` and delivers a
`said` event to everyone in the room.
__END__*/
