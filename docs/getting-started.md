# Getting started

This guide takes you from nothing to a running server that you can test from a browser or from a client in
any language.

## 1. Create a project

```sh
npx rennari-server --lite demo      # a single short server.js
npx rennari-server --app  my_app    # server.js plus src/events/ (one file per area)
cd demo
npm install
```

Until the package is published, run `npm install ../rennari-server-js` inside the project instead, and
generate with `node ../rennari-server-js/bin/rennari-server.js --lite demo`. Generate projects outside
the library folder.

The generator never overwrites an existing folder. It creates:

| File | Purpose |
|---|---|
| `server.js` | Your server: loads the config, registers events, starts listening |
| `config.js` | Private settings, including a freshly generated `TOKEN_APP` (mode 600, not in git) |
| `config.example.js` | The same settings with `CHANGE_ME` as the token, safe to commit |
| `package.json`, `README.md`, `.gitignore` | Project basics |
| `src/events/` (app layout) | `system.js` (echo, ping, whoami) and `chat.js` (rooms) |

## 2. Start it

```sh
node server.js          # lite
npm start               # app
```

You should see `Rennari server listening on ws://127.0.0.1:3000/ws`. Open `http://127.0.0.1:3000/health`;
it answers `{"ok":true}`.

## 3. Talk to it

The generated server answers three events, so you can check any client against it:

| Send | You receive |
|---|---|
| `echo` `{ "message": "hi" }` | `reply` `{ "message": "hi" }` |
| `ping` with any payload | `pong` `{ "got": <your payload> }` |
| `whoami` | `reply` `{ "user_id": 1, "name": "demo" }` |

Use a Rennari client in any language with the same `TOKEN_APP` (copy it from `config.js`) and the same
serializer. For a browser, open `examples/browser-test.html`. It sends JSON, so set
`SERIALIZER: 'json'` in `config.js` and restart.

## 4. Write your own events

```js
rennari.on('add', (ctx, payload) => {
  if (!Number.isFinite(payload?.a) || !Number.isFinite(payload?.b)) return { error: 'numbers required' };
  return { sum: payload.a + payload.b };
});
```

A handler gets `(ctx, payload)`. Whatever it returns is sent back to the client as a `reply`. Always
validate the payload: it comes from the network. See [events.md](events.md).

## 5. Replace the demo login

The generated `authCb` returns a demo identity for everyone who has the app token. Before real use,
validate the user's own token there. See [authentication.md](authentication.md).
