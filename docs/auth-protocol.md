# Rennari authentication protocol

Status: draft, derived from the JavaScript server and client. Every server implementation (Perl, Rust, Python, Go, Java, JavaScript) must follow this document. Words MUST, SHOULD and MAY are used in their usual specification sense.

## 1. Layers

| Layer | Required | Purpose |
|---|---|---|
| 1. App token | Yes (except development mock mode) | Proves the client belongs to the application |
| 2. User auth | No | The application's own check (bearer token, session, ...), supplied as a server callback |

## 2. Credential locations

Each credential may arrive in either place. A server MUST support both.

| Credential | Header (non-browser clients) | First message (browsers and others) |
|---|---|---|
| App token | `X-Rennari-App-Token: <raw token>` | field `app_token` in the `auth` event payload |
| User token | `Authorization: Bearer <token>` | field `token` in the `auth` event payload |

Rules:

- The header value is the raw token. It is not a Bearer token.
- Tokens MUST NOT be accepted in the URL, and the server MUST NOT read them from environment variables or command-line arguments. The server obtains its expected app token from a private configuration file.
- Any other fields in the `auth` payload are passed to the user-auth callback as `auth` (see 5).

## 3. App token format

- 32 to 256 characters from `A-Za-z0-9._~-`.
- The literal `CHANGE_ME` is invalid.
- A server MUST refuse to start if its configured token is invalid (unless development mock mode is on).
- Comparison MUST be constant-time. Compare fixed-length digests (for example SHA-256 of each side) so unequal lengths do not leak or throw.

## 4. Handshake flow

1. Origin check (browsers). If the server has an origin allowlist and the request has an `Origin` header that is not an exact member, answer HTTP 403 before upgrading. A missing `Origin` is allowed (non-browser clients).
2. Upgrade the connection. Authentication happens after the upgrade, so rejections can carry a close code.
3. If `X-Rennari-App-Token` is present:
   - Invalid or wrong: close with 4001, reason `unauthorized`.
   - Valid: layer 1 is satisfied. Go to step 5, with the user token taken from `Authorization` if present.
4. If the header is absent, wait for the first frame:
   - The server MUST accept exactly one frame before authentication, and it MUST be event `auth` with an object payload.
   - No frame within the timeout (default 5000 ms): close 4001, reason `auth_timeout`.
   - Any other first frame, an undecodable frame, or a non-object payload: close 4001, reason `unauthorized`.
   - Take `app_token` from the payload and verify it as in step 3. The remaining fields are `auth`, and `auth.token` is the user token.
5. If a user-auth callback is configured, call it with the request and `{ token, auth }`.
   - Falsy result or an error: close 4001, reason `unauthorized`.
   - Otherwise the result is the connection's identity (an object, normally with `id`).
   - Without a callback, the identity is empty and layer 1 alone suffices.
6. Authenticated: now, and not before, the server MAY send `rennari_session` and process events.

## 5. Callback contract

`authCb(request, { token, auth })`

- `token`: user token from `Authorization: Bearer` or from `auth.token`. May be absent.
- `auth`: the `auth` payload without `app_token`. Empty when credentials came from headers.
- Returns an identity object or a falsy value to reject. MAY be asynchronous.
- The app token MUST NOT reach the callback, any handler, or any log.

## 6. Frames around authentication

- Frames that arrive while the callback is running MUST be queued (limit: 100, then close with 1008) and processed in order after authentication succeeds. They MUST NOT be dropped.
- After authentication, an `auth` frame is ignored with no response. This covers clients that send both a header and the `auth` option.
- `auth` is a reserved event name.
- Frame size limits apply to the first frame as well (default 64 KiB).

## 7. Close codes

| Code | Reason | When |
|---|---|---|
| 4001 | `unauthorized` | Bad or missing credentials, callback rejection or error |
| 4001 | `auth_timeout` | No first frame in time |
| 1008 | `too many frames before authentication` | Queue limit exceeded |

Clients MUST NOT reconnect after 4001.

## 8. Recovery

Authentication runs on every connection, including a resumed one. A `rennari_resume` MUST succeed only when the new connection's identity `id` equals the session's original identity `id`. On mismatch, answer `rennari_resume_failed` with reason `unknown_session`, the same answer as for an unknown session, so session ids cannot be probed.

## 9. Development mock mode

A server MAY offer a mock mode that skips both layers. It MUST refuse to run when `NODE_ENV=production` (or the language's equivalent) unless an explicit force flag is set, and SHOULD bind to localhost.

## 10. Conformance cases

Every server MUST pass these. Server under test: app token `T`, with `authCb` returning `{id: <bearer>}` where noted.

| # | Client does | Expected |
|---|---|---|
| 1 | Header `T`, sends `echo` | `reply` with the same payload |
| 2 | Header with a wrong valid-format token | close 4001 |
| 3 | Header `short` (bad format) | close 4001 |
| 4 | No header, `auth {app_token: T}`, then `echo` immediately | `reply` |
| 5 | No header, `auth {app_token: wrong}` | close 4001 |
| 6 | No header, `auth {}` | close 4001 |
| 7 | No header, first frame `echo` | close 4001 |
| 8 | No header, no frame | close 4001 `auth_timeout` |
| 9 | No header, wait without sending | no frame received |
| 10 | Header `T`, then an `auth` frame, then `echo` | `reply`, connection stays open |
| 11 | Bearer in header, callback sees `token` | accepted |
| 12 | `auth {app_token: T, token: x, extra: 7}` | callback sees `token = x`, `auth.extra = 7`, no `app_token` |
| 13 | Callback returns falsy | close 4001 |
| 14 | Callback throws | close 4001 |
| 15 | Slow async callback, two `echo` frames sent right after `auth` | both replies, in order |
| 16 | Origin not in allowlist | HTTP 403 |
| 17 | Allowed origin plus first-message auth | accepted |
| 18 | Recovery on: user B resumes user A's session | `rennari_resume_failed` |
| 19 | Recovery on: user A resumes A's session | `rennari_resumed` |
| 20 | Server configured with an invalid app token | refuses to start |

The JavaScript test file `tests/server-auth.test.js` implements cases 1 to 19 and the startup check.
