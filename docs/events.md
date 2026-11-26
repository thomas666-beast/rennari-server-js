# Events, rooms and sessions

## Handlers

```js
rennari.on('say', (ctx, payload) => {
  if (typeof payload?.text !== 'string') return { error: 'text required' };
  ctx.broadcast('said', { text: payload.text });
});
```

- A handler receives `(ctx, payload)`.
- A returned value is sent back to the sender as a `reply` event. Returning nothing sends no reply.
- If the client asked for an acknowledgement (its frame carried an `id`), it receives `rennari_ack` once
  the handler has finished without throwing.
- A handler that throws closes the connection with code 4004. Catch errors you expect and return
  `{ error: ... }` instead.
- A frame whose event has no handler closes the connection with code 4003.

Event names match `[A-Za-z0-9_.:-]{1,64}`. Do not use `auth`, `reply` or names starting with
`rennari_`; the protocol uses them.

## The `ctx` object

| Member | Purpose |
|---|---|
| `ctx.id`, `ctx.namespace` | Connection id and the namespace of this event |
| `ctx.identity` | What `authCb` returned |
| `ctx.sendToSelf(event, data)` | Send an event to this client |
| `ctx.sendTo(id, event, data)` | Send to one connection id |
| `ctx.broadcast(event, data)` | Everyone in the namespace; returns how many were reached |
| `ctx.join(room)`, `ctx.leave(room)` | Room membership |
| `ctx.broadcastToRoom(room, event, data)` | Everyone in a room |
| `ctx.rooms()`, `ctx.membersOf(room)` | Inspect rooms |

Connection ids are numbers valid only inside one server process, and a resumed session gets a new one.
Use `ctx.identity.id` when you need a stable user key.

## Rooms

Rooms are created when the first member joins and removed when the last one leaves. Check that the user may
join before calling `ctx.join`:

```js
rennari.on('join', (ctx, payload) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(payload?.room ?? '')) return { error: 'invalid room' };
  if (!canJoin(ctx.identity, payload.room)) return { error: 'not allowed' };
  ctx.join(payload.room);
  return { joined: payload.room };
});
```

## Namespaces

A namespace is a separate set of handlers and rooms on the same connection, for example `/chat` and
`/admin`.

```js
rennari.namespace('/chat').on('hello', (ctx, payload) => ({ from: ctx.namespace }));
```

A client opts in with a `rennari_nsp` message; the server answers `rennari_nsp_ok`. Asking for a namespace
the server does not define, or using one before opting in, closes the connection with code 4005. The
default namespace is `/`.

## Lifecycle hooks

```js
rennari.onConnect((conn, identity) => {});          // conn.id
rennari.onDisconnect((conn, identity) => {});
rennari.onError((conn, kind, detail) => {});        // bad_frame, unknown_event, unknown_namespace, handler_error
```

A hook that throws is logged and ignored.

## Session recovery

With `RECOVERY: true`, a dropped client can resume:

1. The server sends `rennari_session` with a session id when a client connects. Every later server frame
   carries an offset.
2. After a disconnect the server keeps the session for `recoveryWindow` seconds (default 120) and buffers
   events addressed to it.
3. The client reconnects, logs in again, and sends `rennari_resume` with its session id and the last
   offset it saw.
4. If the identity matches, the server restores namespaces and rooms, replays what the client missed, and
   answers `rennari_resumed`. Otherwise it answers `rennari_resume_failed` and the client starts fresh.

Sessions live in memory, so a restart ends them.

## Limits to know

- State (connections, rooms, sessions) is in memory in one process. Running several server processes needs
  your own shared layer; Rennari does not provide one yet.
- Frames larger than `maxBytes` (64 KiB by default) are refused.
- A client cannot send more than 100 frames before login finishes.
