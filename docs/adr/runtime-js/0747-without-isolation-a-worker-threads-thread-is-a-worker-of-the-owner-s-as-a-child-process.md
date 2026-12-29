# ADR 0747: Without isolation a worker_threads thread is a Worker of the owner's, as a child process

Status: Accepted
Date: 2026-12-29

> `new Worker` runs a thread in the Worker realm a no-COI child process has; what needs shared memory is refused by name.

## Context

ADR-0470 D2 refused every `worker_threads.Worker` on a page without isolation, plain ones too: no realm but
the owner's could reach the project's files. Since then a child process has such a realm (ADR-0539), the
owner starts and ends it (ADR-0673), and its file calls are answered by a private file (ADR-0737).

Chromium 148 without isolation: `SharedArrayBuffer` and shared `WebAssembly.Memory` exist, `Atomics.wait`
sleeps on them, `postMessage` of either throws `DataCloneError`. So a thread that only gets messages can run
(SvelteKit's `vite build`, `@rollup/plugin-terser`, `jest --workerThreads`, Vitest's `--pool=threads`), one that
shares memory cannot (`pino` transports, `piscina`, threaded WebAssembly).

## Decision

1. Supersedes ADR-0470 D2 and its part of D3. The `Worker` class and its message channel are the kernel's
   (`worker_threads-realm.ts`); a host gives the start of the realm (`StartThreadRealm`): the kernel's, or the
   owner's (`ipc/no-coi-thread.ts`), over the starter it shares with child processes (`ipc/no-coi-realm.ts`).
2. The thread has its creator's pid and is in the process table as a kernel thread is: hidden, under its
   process, with its own route, by which the children it starts are its process's. It ends with its realm's
   program, with its creator's realm, and by `terminate()` in that call.
3. Without a Service Worker there is no such realm: `new Worker` throws `worker_threads.Worker`, as before.
4. Refused by name, each of them shared memory with isolation: a `SharedArrayBuffer` or a shared memory in a
   message or `workerData` (`worker_threads.Worker.shared-memory`), a `MessagePort` in a `transferList`
   (`….port`: the ends tell each other of their close there, ADR-0653), `receiveMessageOnPort`.
5. The shared-memory refusal throws, whoever called: glue around WebAssembly may take it and go on without
   the thread. Where a call from WebAssembly (its frame is in the stack) was refused a `WebAssembly.Memory`, and
   the next one posts to that same thread, the glue dropped the refusal, and the compiled code would wait for ever for a thread without
   its memory (`@tailwindcss/oxide` 4.3.5): the program ends there, the reason on stderr, code 1, no `'exit'`
   listener. rolldown, whose glue makes a number of the throw and then waits, is refused as it loads (#2055).
6. A program that ends leaves its threads and children refused at once, but their Workers are terminated only if
   this realm runs on (`settleNoCoiEnds`). If the owner is replaced they end with it: terminated just before, their
   notices are dropped and Chromium keeps the owner until reload (ADR-0548). An owner still there after
   250 ms, its last flush held by the disk, terminates them. Threads made this common: a program
   often ends with them alive.
7. A child's or a thread's Worker is asked for in the `spawn` or `new Worker` call itself.
8. `os.cpus()` stays one CPU: a program that sizes its pool by it runs without threads, as before.
9. A thread whose first message was refused (a port, shared memory) holds its program no more, nor does the other
   end of a port that could not go: the program may take the refusal, print it and wait for its own end, which
   those two would keep off for ever (`ng build`, over piscina; Vitest 3, over tinypool). If nothing else is left
   the program ends, with code 1 and the refusal on stderr where it set no code itself. A later message to the
   thread or from it, or `terminate()`, makes the thread hold again.

## Alternatives

- A same-realm thread: no loop of its own; ADR-0470 measured Vite 8 not settling on it.
- End the program at any shared memory sent, or at any refused to WebAssembly: ends programs whose code or glue
  takes the refusal (`esbuild-wasm`).
- A deadline for a program that stands still: any long computation stands as still.

## Consequences

- A main program that sleeps in WebAssembly after all its glue's calls are past is not ended by this: its realm
  is the owner's own, and Stop replaces that. A child process or a thread is ended by its creator.
- The children a thread starts end with it; Node's go on after `terminate()`. One it asked for in the very turn it
  is ended may still seem alive to `process.kill(pid, 0)` until its process ends: its start never reached the owner.
- Start set + runner: +3.7 KB gzip (2026-12-29). None of it waits for the first `new Worker`: that call starts the
  thread, whose creator may block on it next.
- §9 ends too early a program that took the refusal and waits for a thread that works on its `workerData` alone: aloud.
