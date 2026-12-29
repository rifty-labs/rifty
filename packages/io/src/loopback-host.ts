/**
 * The hosts that are the project itself, as a URL names them: 127/8, `::1`, the address of no machine (Linux
 * connects it to its loopback; a server's `address()` says `::`), their mapped spellings, `localhost`. Not
 * `*.localhost`: a program reaches the user's machine by such a name (ADR-0676). A preview page's script
 * has its source. For the host of a URL the rule is enough: `isLoopbackHost` brings `isIPv6` and Node's primordials,
 * which a page and the service worker do without.
 */
export const loopbackHost =
  /^(?:localhost\.?|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:(?:0:0|7f[\da-f]{2}:[\da-f]{1,4})\])$/i;
