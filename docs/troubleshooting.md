# Troubleshooting

## The server will not start

| Message | Cause and fix |
|---|---|
| `config.js not found ...` | Copy `config.example.js` to `config.js`, set `TOKEN_APP`, then `chmod 600 config.js`. The file is looked up next to the script you started. |
| `config.js must be private ...` | Run `chmod 600 config.js`. The file holds your app token. |
| `TOKEN_APP must be 32-256 characters ...` | The token is missing, too short, still `CHANGE_ME`, or has characters outside `A-Za-z0-9._~-`. |
| `SERIALIZER must be 'msgpack' or 'json'`, `PORT must be ...` | Fix the named setting in `config.js`. |
| `appToken is required ...` | You created `RennariServer` yourself without `appToken`. Pass `config.TOKEN_APP`, or use `RennariServer.fromConfig(config)`. |
| `Cannot find package '@thomas57/rennari-server-js'` | The package is not installed in the project. While it is unpublished, run `npm install ../rennari-server-js`. |
| `does not provide an export named 'loadConfig'` | The library's `src/index.js` does not export it. Add `export { loadConfig, validateConfig, RennariConfigError } from './config.js';`. |
| `RennariServer.fromConfig is not a function` | The library's `src/server.js` is an older version. Update it. |
| `EADDRINUSE` | Another process uses the port. Change `PORT` or stop the other process. |

## A client connects, then closes with 4001

The server log says why, and the client is told only `unauthorized`. The usual causes:

- **Wrong or mistyped app token.** Compare it with `config.js`. A trailing space or newline from copying
  breaks it.
- **Serializer mismatch.** The first message could not be read because the client sends JSON and the server
  expects msgpack, or the other way round. Set the same `SERIALIZER` on both and restart the server.
- **First message was not `auth`** (browsers). `auth` must come before anything else.
- **No first message within 5 seconds** (`auth_timeout`).
- **Your `authCb` returned `null`** or threw. Check its logic and the bearer token the client sent.
- **Server and client use different config files.** Check you are running the project you think you are.

Do not retry on 4001; fix the cause first.

## A browser connection fails with 1006

Code 1006 means the connection never completed. Check, in order:

- The URL, scheme and port. Use `ws://` locally and `wss://` over HTTPS.
- Whether the server is running.
- `ALLOWED_ORIGINS`: when it is set, the page's exact origin (scheme, host and port) must be in the list.
  A page opened from `file://` has the origin `null`; serve it over HTTP instead.
- A page served over HTTPS cannot open `ws://`; use `wss://`.

## The connection closes right after I send an event

- **4003**: no handler is registered for that event name.
- **4004**: your handler threw. Look for `handler '<name>' died` in the log.
- **4005**: the namespace does not exist on the server, or the client did not join it first.
- **4002**: the frame was malformed or too large.

## A resume does not work

- `RECOVERY` must be `true` on the server (otherwise 4006).
- The same identity `id` must log in again. If your `authCb` returns no stable `id`, resume fails.
- The session lasts `recoveryWindow` seconds (120 by default) and does not survive a server restart.

## Messages seem lost after a reconnect

Without recovery, anything sent while the client was away is gone. Turn recovery on, or have the client
ask for the state it needs after it reconnects.

## Still stuck?

Run the server with the default console logger and reproduce the problem. Each rejection logs a line such as
`connection rejected: ...`. Note the line and the close code the client received.
