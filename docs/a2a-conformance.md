# What the local agents implement of A2A

The local agents (unslop, unslop-code, web search, and the agents made with `meshctl new` or the agent kit) implement the A2A protocol version 1.0 (specification release 1.0.1) over the JSON-RPC 2.0 binding, on this Mac's loopback address behind a bearer token; they answer all eleven A2A operations, support streaming, and do not support push notifications, the extended agent card or multi-turn tasks.

This page says exactly what that means. Section numbers are the specification's own
([a2a-protocol.org/latest/specification](https://a2a-protocol.org/latest/specification/)).

- **Version:** A2A 1.0. Each card's one interface says `protocolBinding: "JSONRPC"` and
  `protocolVersion: "1.0"`. A request must name version `1.0` or `1.0.<n>`, in the `A2A-Version`
  header or, when no header is sent, as the `A2A-Version` request parameter (`POST /?A2A-Version=1.0`,
  §3.6.1). Anything else, an empty or missing version included (which §3.6.2 reads as 0.3), is
  `-32009` VersionNotSupportedError. Only the 1.0 method names are served: the 0.3 names
  (`message/send`, `tasks/get`, …) are unknown methods.
- **Binding:** JSON-RPC 2.0 over HTTP (§9): `POST /` with `Content-Type: application/json`;
  streams are `text/event-stream`, each event a full JSON-RPC response with the request's id.
- **Two servers, one behaviour.** unslop and unslop-code run on a hand-written server
  (`packages/mesh/src/a2a.ts`). Web search, made agents and the kit's echo example run on
  `@a2a-js/sdk` behind the kit's front door (`packages/mesh/src/kit/front-door.ts`). Both are
  tested request by request in `packages/mesh/test/a2a-operations.test.ts`.
- **Not covered:** request-post's server is not in this repository; nothing here is a claim about it.

## The eleven operations

| Operation (§3.1) | JSON-RPC method | What it does here |
|---|---|---|
| Send Message | `SendMessage` | Starts one task and waits for it to end, or with `configuration.returnImmediately: true` answers as soon as the task exists (§3.2.2). |
| Send Streaming Message | `SendStreamingMessage` | Starts one task and streams it: the Task first, then status updates, then the artifact with `TASK_STATE_COMPLETED`. Only status is streamed while the task runs; the result arrives once, at the end. |
| Get Task | `GetTask` | Returns one of the caller's tasks. `historyLength` is taken; no history is kept, so none is returned. |
| List Tasks | `ListTasks` | Lists the caller's own tasks only (§3.1.4), newest status timestamp first (ties by id). Filters: `contextId`, `status`, `statusTimestampAfter` (inclusive). `pageSize` 1 to 100, 50 when not given; paging uses an opaque cursor, and `nextPageToken` is always present and `""` on the last page. `totalSize` counts every match before paging. Artifacts are left out unless `includeArtifacts: true`. A page token that is not in the form of this agent’s cursors, or a parameter out of range, is `-32602`. |
| Cancel Task | `CancelTask` | Cancels a running or waiting task. A cancelled task is returned as it is (§3.3.1); any other finished task is `-32002` TaskNotCancelableError. |
| Subscribe to Task | `SubscribeToTask` | Streams a task that is still running, in the same format as a streaming send: the Task first (§3.1.6), then its updates, ending at its terminal state. Several streams may follow one task; closing one leaves the others. A finished task is `-32004`; an unknown task, or another caller's, is `-32001`. |
| Create Push Notification Config | `CreateTaskPushNotificationConfig` | Not supported: `-32003` PushNotificationNotSupportedError (§3.3.4). |
| Get Push Notification Config | `GetTaskPushNotificationConfig` | Not supported: `-32003`. |
| List Push Notification Configs | `ListTaskPushNotificationConfigs` | Not supported: `-32003`. |
| Delete Push Notification Config | `DeleteTaskPushNotificationConfig` | Not supported: `-32003`. |
| Get Extended Agent Card | `GetExtendedAgentCard` | Not supported: `-32004` UnsupportedOperationError (§3.3.4). |

Every card says `streaming: true` and `pushNotifications: false`, and none sets `extendedAgentCard`.
A task belongs to the bearer token that created it: another token's task is not found (§3.3.2).
Each agent keeps the last 64 finished tasks, in memory, until it stops.

## Not supported, and the error each gets

| Not supported | Error |
|---|---|
| Push notifications: the four config operations (and, on unslop and unslop-code, a push config in a send's `configuration`; the kit's front door refuses that field with `-32602`, see "Fields" below) | `-32003` PushNotificationNotSupportedError |
| The extended agent card | `-32004` UnsupportedOperationError |
| Multi-turn: a message whose `taskId` names one of the caller's tasks, running or finished | `-32004` UnsupportedOperationError (one call is one task) |
| A message whose `taskId` names no task, or another caller's (§3.4.2) | `-32001` TaskNotFoundError |
| A part whose media type the card does not take (§3.1.1): unslop takes `text/plain`, unslop-code `application/json`, kit agents `text/plain` | `-32005` ContentTypeNotSupportedError |
| A client `contextId` the agent will not keep (§3.4.1): unslop and unslop-code keep a string of 1 to 128 characters; kit agents take none | `-32602`, never a new contextId in its place |

Other refusals follow JSON-RPC 2.0: a body that is not JSON is `-32700`; a request that is not a
Request object (no `method`, or `jsonrpc` other than `"2.0"`) is `-32600`; an unknown method is
`-32601`; a missing `messageId`, or a part that is not exactly one of `text`, `raw`, `url` and
`data` (§4.1.6), is `-32602`.

**Fields (§5.7, "Implementations SHOULD ignore unrecognized fields").** Both servers ignore a key
that A2A does not define, at any level of the request. The hand-written server reads the fields it
uses and ignores the rest. The kit's front door rebuilds each request from an allowlist, so the SDK
only ever sees those fields: a key A2A does not define is dropped. A field A2A 1.0.1 does define
that the front door does not take is refused with `-32602`, in camelCase or in the proto's
snake_case spelling, because ignoring it would change what the caller asked for: `tenant` (these
agents serve one tenant), a message's `contextId`, `extensions` or `referenceTaskIds`, a part's
`filename` or `metadata`, a request's `metadata`, and a push config in a send's `configuration`
(A2A 0.3's `blocking` and `pushNotificationConfig` too). So the SDK's snake_case aliases stay
unreachable.

Every A2A error (`-32001` to `-32009`) carries a `google.rpc.ErrorInfo` entry in `error.data`
(§9.5), for example:

```json
{ "code": -32001, "message": "Task not found", "data": [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "TASK_NOT_FOUND", "domain": "a2a-protocol.org" }] }
```

## Scope

- The agents listen on `127.0.0.1` only and publish `http://127.0.0.1:<port>/`. Plain http is
  for this machine's loopback address only: the specification requires encrypted transport for
  production deployments (§7.1, §13.4), so TLS is required before any agent is served off this
  machine. Nothing in this repository serves one there.
- Every request but the card needs `Authorization: Bearer <token>`; a missing or wrong token is
  HTTP 401 with `WWW-Authenticate: Bearer`. A request with an `Origin` header, or a `Host` other
  than `127.0.0.1:<port>`, is HTTP 403.
- The card is public at `/.well-known/agent-card.json`, with `Cache-Control: max-age=60` and an
  `ETag` of its bytes (§8.6.1).

## Known deviations from SHOULDs

- **`acceptedOutputModes` (§3.2.2, "Agents SHOULD use this to tailor their output").** Taken but not
  used: each agent's output is the one its card lists in `defaultOutputModes`.
- **A request id with a fractional part (JSON-RPC 2.0, "Numbers SHOULD NOT contain fractional parts").** The kit's front
  door refuses such a request with `-32600`; a string, a whole number and `null` are taken. The
  hand-written server takes any number.
- **Rate limiting and logging failed authentication (§13.4).** Neither server limits or logs
  requests refused for their token. Each has its own load limits: unslop and unslop-code run one
  task and queue one, within a daily budget; a kit agent takes at most 16 open connections.

## Tested, not certified

The behaviour above is tested against both servers in this repository. No run of the A2A
project's own conformance tests has been made yet, so the project says the agents *implement* A2A
1.0, not that they are *conformant*.
