# Authentication

Rennari checks every connection in two layers before it processes any event. The exact rules for
implementers are in [auth-protocol.md](auth-protocol.md); this page explains how to use them.

## Layer 1: the app token (required)

A shared secret, `TOKEN_APP`, that proves a client belongs to your application. It is 32 to 256
characters from `A-Za-z0-9._~-`, and `CHANGE_ME` is rejected.

Where it lives:

- On the server, in the private `config.js` (mode 600, not in git).
- In each client, in its own private config.

It is never read from a URL, an environment variable or a command-line argument, because those end up
in logs, process lists and shell history.

How a client sends it:

| Client | How |
|---|---|
| Node, Perl, Rust, Python, Go, Java | Header `X-Rennari-App-Token: <token>` during the handshake |
| Browser | First message: event `auth` with `{ "app_token": "<token>" }` |

Browsers cannot set custom headers on a WebSocket, which is why the first message exists. The server
accepts nothing else first, closes after 5 seconds if no `auth` arrives, and sends nothing until login
succeeds.

## Layer 2: your own user check (optional)

Pass an `authCb` to decide who the user is:

```js
const rennari = RennariServer.fromConfig(config, {
  authCb: async (req, { token, auth }) => {
    const user = await findUserByToken(token);
    return user ? { id: user.id, name: user.name } : null;   // null rejects the connection
  },
});
```

- `token` is the bearer token: from `Authorization: Bearer <token>` (Node) or the `token` field of the
  `auth` message (browser).
- `auth` holds the other fields of the `auth` message, without `app_token`. Use it for extra data such
  as a tenant id.
- The identity you return is available as `ctx.identity` in every handler and in the connect and
  disconnect hooks. Include a stable `id`: session recovery requires the same `id` to resume.
- Without an `authCb`, the app token alone is enough and the identity is `{}`.

## Important for browser apps

Anything in a web page is visible to the people who use it, so a browser's app token is not a secret.
It tells you the request comes from your app, not who the user is. Browser apps therefore need a real
`authCb` that checks a per-user token, and a server that browsers can reach should set
`ALLOWED_ORIGINS`.

## When login fails

The server closes the connection with code **4001** and the reason `unauthorized` or `auth_timeout`.
Clients must not reconnect, because retrying with the same credentials cannot succeed. The client sees
the same reason for every failure so that it cannot learn which check failed. The server log tells you
which one; see [troubleshooting.md](troubleshooting.md).

## Reconnecting

Login runs on every connection, including a reconnect. If recovery is on, a session can only be resumed
by the same identity `id` that created it.

## Development mode

`mock: true` skips both layers so you can try events quickly. The server refuses it when
`NODE_ENV=production` unless `forceMock` is also set. Never use it on a reachable server.
