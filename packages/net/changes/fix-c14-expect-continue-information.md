### Fixed

- `http.request` to the outside with `Expect: 100-continue` whose program waits for the `100` by `'information'` is refused after 10 s with `NotImplementedError('http.request.expect')`, as one waiting by `'continue'`. It hung without a word and sent nothing. A program that sends its body anyway still gets its answer.
- Corrects the v0.15.0 note "a head with `Expect` goes out at once, as in Node, not with the body": so it does to a server of the project; to the outside a browser sends the head only with the whole body, and no `100` comes.
