### Fixed

- `http.request` to the outside with `Expect: 100-continue` whose program waits for the `100` by `'information'` is refused after 10 s with `NotImplementedError('http.request.expect')`, as one waiting by `'continue'`. It hung without an error and sent nothing. One that begins its body within those 10 s still gets its answer; one that listens for another reason and begins it later is refused too.
- A request without a body (`GET`) to the outside with `Expect: 100-continue` and a `'continue'` listener, not ended, is not refused at 10 s while its answer is slow: it is sent at once.
- Corrects the v0.15.0 note "a head with `Expect` goes out at once, as in Node, not with the body": so it does to a server of the project; to the outside a browser sends the head only with the whole body, and no `100` comes.
