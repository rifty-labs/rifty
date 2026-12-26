// Measurement only (never product): glibc's own accounting, readable from the probed worker.
//   info() -> { arena, hblkhd, uordblks, fordblks, keepcost, narenas }   bytes (mallinfo2)
//   trim() -> malloc_trim(0)'s return (1: memory was given back)
#include <malloc.h>
#include <stdio.h>
#include <string.h>
#include <node_api.h>

static void put(napi_env env, napi_value o, const char* k, double v) {
  napi_value x; napi_create_double(env, v, &x); napi_set_named_property(env, o, k, x);
}
static napi_value info(napi_env env, napi_callback_info cbi) {
  struct mallinfo2 m = mallinfo2();
  napi_value o; napi_create_object(env, &o);
  put(env, o, "arena", (double)m.arena);
  put(env, o, "hblkhd", (double)m.hblkhd);
  put(env, o, "uordblks", (double)m.uordblks);
  put(env, o, "fordblks", (double)m.fordblks);
  put(env, o, "keepcost", (double)m.keepcost);
  // Arenas: count <heap nr=...> in malloc_info's XML.
  char* buf = NULL; size_t len = 0; FILE* f = open_memstream(&buf, &len);
  int n = 0;
  if (f) { malloc_info(0, f); fclose(f); for (char* p = buf; (p = strstr(p, "<heap nr=")); p++) n++; free(buf); }
  put(env, o, "narenas", (double)n);
  return o;
}
static napi_value trim(napi_env env, napi_callback_info cbi) {
  napi_value x; napi_create_int32(env, malloc_trim(0), &x); return x;
}
NAPI_MODULE_INIT() {
  napi_value f;
  napi_create_function(env, "info", NAPI_AUTO_LENGTH, info, NULL, &f); napi_set_named_property(env, exports, "info", f);
  napi_create_function(env, "trim", NAPI_AUTO_LENGTH, trim, NULL, &f); napi_set_named_property(env, exports, "trim", f);
  return exports;
}
