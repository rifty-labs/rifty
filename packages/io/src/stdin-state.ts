/**
 * What `poll(2)` finds on an fd 0, taking nothing: `'data'` a read answers now (a terminal's `^D`
 * too, with no bytes); `'last'` the same, its writer gone; `'end'` nothing left and none to come;
 * `'file'` a file or `/dev/null` (epoll refuses them); `'none'` a read would wait.
 */
export type StdinState = 'data' | 'last' | 'end' | 'file' | 'none';
