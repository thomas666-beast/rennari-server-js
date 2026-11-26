# Wire format

This page describes what travels on the socket, for anyone writing a client or another server. Login
rules are in [auth-protocol.md](auth-protocol.md).

## Frames

Every message is one frame, encoded with the serializer both sides agreed on (`msgpack` or `json`;
`msgpack` is the default). A frame is a map with these keys:

| Key | Required | Meaning |
|---|---|---|
| `e` | yes | Event name, matching `[A-Za-z0-9_.:-]{1,64}` |
| `d` | yes | Payload, any serializable value (the key must be present, even for `null`) |
| `id` | no | Acknowledgement id from the sender, digits only (up to 20) |
| `o` | no | Offset, set by the server on every frame when recovery is on |
| `n` | no | Namespace; omitted for the default `/`; otherwise matches `/[A-Za-z0-9_.:/-]{0,63}` |

The server sends frames as binary messages. It accepts text or binary. In `json` mode the bytes are UTF-8
JSON. Anything that is not a map, lacks `e` or `d`, has an invalid field, or is larger than the size limit
(64 KiB by default) is a bad frame and closes the connection with code 4002.

Unknown keys are not part of the protocol; do not rely on them.

## Reserved events

| Event | Direction | Payload | Meaning |
|---|---|---|---|
| `auth` | client to server | `{ app_token, token?, ... }` | First message from browsers; ignored afterwards |
| `reply` | server to client | handler result | Return value of a handler |
| `rennari_ack` | server to client | `{ id }` | The handler for the frame with that `id` finished |
| `rennari_nsp` | client to server | `{ name }` | Join a namespace |
| `rennari_nsp_ok` | server to client | `{ name }` | Namespace joined |
| `rennari_session` | server to client | `{ id }` | Session id (recovery only) |
| `rennari_resume` | client to server | `{ session_id, offset }` | Resume a session |
| `rennari_resumed` | server to client | `{ session_id, offset }` | Resume succeeded |
| `rennari_resume_failed` | server to client | `{ reason }` | Resume refused |

## Typical exchange

```
client                                   server
  |-- handshake (header token, Node) ---->|
  |-- {e:"auth", d:{app_token}} --------->|   browsers only; must be first
  |-- {e:"echo", d:{message:"hi"}, id:1}->|
  |<-- {e:"reply", d:{message:"hi"}} -----|
  |<-- {e:"rennari_ack", d:{id:1}} -------|
```

## Close codes

| Code | Meaning | Reconnect? |
|---|---|---|
| 1000 / 1001 | Normal close / server shutting down | Yes after 1001 |
| 1008 | Too many frames before login | No |
| 1009 | Message too large (from the WebSocket layer) | No |
| 4001 | Unauthorized or `auth_timeout` | **No** |
| 4002 | Bad frame | No |
| 4003 | Unknown event | No |
| 4004 | Handler error | No |
| 4005 | Unknown namespace | No |
| 4006 | Resume requested but recovery is off | No |

## Compatibility rule

Every Rennari implementation (Perl, Rust, JavaScript, Python, Go, Java) must use these frame keys, event
names and close codes unchanged, so that a client in one language works against a server in another. The
conformance cases in [auth-protocol.md](auth-protocol.md) are the shared test.
