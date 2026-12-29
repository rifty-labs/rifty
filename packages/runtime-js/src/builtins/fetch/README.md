# Fetch owner

`install.ts`: `nodeFetch`, the `fetch` part an entry hands in (ADR-0622): the generated undici classes as Node's globals. `../fetch-globals.ts` installs it, or io's `fetchAbsent`, with what every realm keeps (host fetch, web streams).
`dispatcher.ts`: undici's fetch algorithm over `node:http`'s route, for the project's own servers (ADR-0676).
`web-socket.ts`: undici's `WebSocket` over `net`'s request; only inside `node-websocket.js`.
`network.ts`: browser transport, explicit ceilings, one response body/ref.
`platform.ts`: proxy identity, warning and USV bindings. Abort and finalization use Node stream state (ADR-0613).
`@riftydev/io` host fetch: browser resource I/O across independently bundled entries.
`generated/`: pinned upstream class graph (`classes.js`, at boot) and algorithm (`algorithm.js`, by the first loopback request) and `WebSocket` (`node-websocket.js`, a file; ADR-0640), source hashes, license; generator only.

No native Body-consumer wrappers, socket implementation or guest-package patches.
ADR-0541; differential proof: `tests/browser-unit/node-fetch-guest.spec.ts`.
