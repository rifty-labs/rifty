/* SQLite's VFS over the host's files (ADR-0743): each call is an import of module "vfs", answered by
 * runtime-js `builtins/better-sqlite3/vfs.ts`. No xShm*: SQLite answers journal_mode = WAL with delete. */
#include "sqlite3.h"
#include <string.h>
#define IMP(n) __attribute__((import_module("vfs"), import_name(#n))) extern
IMP(open) int vfs_open(const char *path, int flags, int *id);
IMP(close) int vfs_close(int id);
IMP(read) int vfs_read(int id, void *to, int n, double at);
IMP(write) int vfs_write(int id, const void *from, int n, double at);
IMP(truncate) int vfs_truncate(int id, double size);
IMP(sync) int vfs_sync(int id);
IMP(size) double vfs_size(int id);
IMP(lock) int vfs_lock(int id, int level);
IMP(unlock) int vfs_unlock(int id, int level);
IMP(reserved) int vfs_reserved(int id);
IMP(remove) int vfs_remove(const char *path);
IMP(access) int vfs_access(const char *path, int mode);
IMP(full) int vfs_full(const char *path, int n, char *to);
IMP(sleep) void vfs_sleep(int us);
IMP(random) void vfs_random(void *to, int n);
IMP(now) double vfs_now(void);
typedef struct { sqlite3_file base; int id; } File;
#define ID(f) (((File *)(f))->id)
static int fClose(sqlite3_file *f){return vfs_close(ID(f));}
static int fRead(sqlite3_file *f,void *d,int n,sqlite3_int64 at){return vfs_read(ID(f),d,n,(double)at);}
static int fWrite(sqlite3_file *f,const void *d,int n,sqlite3_int64 at){return vfs_write(ID(f),d,n,(double)at);}
static int fTruncate(sqlite3_file *f,sqlite3_int64 n){return vfs_truncate(ID(f),(double)n);}
static int fSync(sqlite3_file *f,int flags){return vfs_sync(ID(f));}
static int fSize(sqlite3_file *f,sqlite3_int64 *n){double s=vfs_size(ID(f));if(s<0)return SQLITE_IOERR_FSTAT;*n=(sqlite3_int64)s;return SQLITE_OK;}
static int fLock(sqlite3_file *f,int l){return vfs_lock(ID(f),l);}
static int fUnlock(sqlite3_file *f,int l){return vfs_unlock(ID(f),l);}
static int fReserved(sqlite3_file *f,int *r){*r=vfs_reserved(ID(f));return SQLITE_OK;}
static int fControl(sqlite3_file *f,int op,void *a){return SQLITE_NOTFOUND;}
static int fSector(sqlite3_file *f){return 512;}
static int fTraits(sqlite3_file *f){return 0;}
static const sqlite3_io_methods IO={1,fClose,fRead,fWrite,fTruncate,fSync,fSize,fLock,fUnlock,fReserved,fControl,fSector,fTraits};
static int xOpen(sqlite3_vfs *v,const char *z,sqlite3_file *f,int flags,int *out){f->pMethods=0;if(!z)return SQLITE_CANTOPEN;int rc=vfs_open(z,flags,&ID(f));if(rc)return rc;f->pMethods=&IO;if(out)*out=flags;return SQLITE_OK;}
static int xDelete(sqlite3_vfs *v,const char *z,int s){return vfs_remove(z);}
static int xAccess(sqlite3_vfs *v,const char *z,int m,int *r){*r=vfs_access(z,m);return SQLITE_OK;}
static int xFull(sqlite3_vfs *v,const char *z,int n,char *o){return vfs_full(z,n,o);}
static int xRandom(sqlite3_vfs *v,int n,char *o){vfs_random(o,n);return n;}
static int xSleep(sqlite3_vfs *v,int us){vfs_sleep(us);return us;}
static int xNow(sqlite3_vfs *v,double *t){*t=vfs_now()/86400000.0+2440587.5;return SQLITE_OK;}
static int xNow64(sqlite3_vfs *v,sqlite3_int64 *t){*t=(sqlite3_int64)vfs_now()+210866760000000LL;return SQLITE_OK;}
static int xError(sqlite3_vfs *v,int n,char *o){return 0;}
static sqlite3_vfs V={2,sizeof(File),512,0,"unix",0,xOpen,xDelete,xAccess,xFull,0,0,0,0,xRandom,xSleep,xNow,xError,xNow64};
int sqlite3_os_init(void){return sqlite3_vfs_register(&V,1);}
int sqlite3_os_end(void){return SQLITE_OK;}
int sqlite3_load_extension(sqlite3 *db,const char *f,const char *p,char **e){if(e)*e=sqlite3_mprintf("Not implemented: better-sqlite3.loadExtension (a native extension)");return SQLITE_ERROR;}
int sqlite3_enable_load_extension(sqlite3 *db,int on){return SQLITE_OK;}
/* libc's, for an aborted backup's file (`src/objects/backup.cpp`): it has no files here. */
int remove(const char *z){char at[513];return vfs_full(z,sizeof at,at)||vfs_remove(at)?-1:0;}
