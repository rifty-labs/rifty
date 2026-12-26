// Measurement only (never product), an LD_PRELOAD for the probed worker: every malloc / calloc / realloc /
// posix_memalign / aligned_alloc / memalign of ≥ 128 KiB is logged with its thread and a short backtrace, one line
// each, to $BIGALLOC_DIR/<pid>.txt:  <bytes> <fn> <tid> <thread name> | <module>!<symbol>+0x<off> | …
// Frames resolve by dladdr (dynamic symbols): isolated-vm's prebuild is stripped, so its frames are its
// module + the nearest exported symbol, read with care. JIT frames end the walk (no unwind info).
#define _GNU_SOURCE
#include <dlfcn.h>
#include <execinfo.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#define BIG (128 * 1024)
static void *(*real_malloc)(size_t);
static void *(*real_calloc)(size_t, size_t);
static void *(*real_realloc)(void *, size_t);
static int (*real_posix_memalign)(void **, size_t, size_t);
static void *(*real_aligned_alloc)(size_t, size_t);
static void *(*real_memalign)(size_t, size_t);
static void (*real_free)(void *);
static __thread int in_hook;
static int fd = -1;
// dlsym's own calloc before real_calloc is known.
static char boot[4096];
static size_t boot_used;

static void init(void) {
  if (real_malloc) return;
  real_calloc = dlsym(RTLD_NEXT, "calloc");
  real_malloc = dlsym(RTLD_NEXT, "malloc");
  real_realloc = dlsym(RTLD_NEXT, "realloc");
  real_posix_memalign = dlsym(RTLD_NEXT, "posix_memalign");
  real_aligned_alloc = dlsym(RTLD_NEXT, "aligned_alloc");
  real_memalign = dlsym(RTLD_NEXT, "memalign");
  real_free = dlsym(RTLD_NEXT, "free");
}

static void out(const char *s, size_t n) {
  if (fd < 0) {
    const char *dir = getenv("BIGALLOC_DIR");
    char path[512];
    snprintf(path, sizeof path, "%s/%d.txt", dir ? dir : "/tmp", (int)getpid());
    if (dir) mkdir(dir, 0755);
    fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);
  }
  if (fd >= 0) (void)!write(fd, s, n);
}

static void record(size_t size, const char *fn) {
  if (size < BIG || in_hook) return;
  in_hook = 1;
  void *bt[20];
  int n = backtrace(bt, 20);
  char line[4096];
  char name[17] = {0};
  prctl(PR_GET_NAME, name, 0, 0, 0);
  int at = snprintf(line, sizeof line, "%zu %s %ld %s", size, fn, (long)syscall(SYS_gettid), name);
  for (int i = 2; i < n && at < (int)sizeof line - 200; i++) {
    Dl_info info;
    if (dladdr(bt[i], &info) && info.dli_fname) {
      const char *mod = strrchr(info.dli_fname, '/');
      mod = mod ? mod + 1 : info.dli_fname;
      if (info.dli_sname)
        at += snprintf(line + at, sizeof line - at, " | %s!%s+0x%lx", mod, info.dli_sname,
                       (unsigned long)((char *)bt[i] - (char *)info.dli_saddr));
      else
        at += snprintf(line + at, sizeof line - at, " | %s!?+0x%lx", mod,
                       (unsigned long)((char *)bt[i] - (char *)info.dli_fbase));
    } else
      at += snprintf(line + at, sizeof line - at, " | ?");
  }
  line[at++] = '\n';
  out(line, at);
  in_hook = 0;
}

void *malloc(size_t n) {
  init();
  record(n, "malloc");
  return real_malloc(n);
}
void *calloc(size_t a, size_t b) {
  if (!real_calloc) {
    if (real_malloc == NULL && boot_used + a * b <= sizeof boot) {
      void *p = boot + boot_used;
      boot_used += (a * b + 15) & ~(size_t)15;
      return p;
    }
    init();
  }
  record(a * b, "calloc");
  return real_calloc(a, b);
}
void *realloc(void *p, size_t n) {
  init();
  record(n, "realloc");
  return real_realloc(p, n);
}
int posix_memalign(void **p, size_t a, size_t n) {
  init();
  record(n, "posix_memalign");
  return real_posix_memalign(p, a, n);
}
void *aligned_alloc(size_t a, size_t n) {
  init();
  record(n, "aligned_alloc");
  return real_aligned_alloc(a, n);
}
void *memalign(size_t a, size_t n) {
  init();
  record(n, "memalign");
  return real_memalign(a, n);
}
void free(void *p) {
  if ((char *)p >= boot && (char *)p < boot + sizeof boot) return;
  if (!real_free) init();
  real_free(p);
}
__attribute__((constructor)) static void warm(void) {
  init();
  void *bt[2];
  in_hook = 1;
  backtrace(bt, 2);
  in_hook = 0;
}
