// Loaded into the processes of BLADE by tests/flush.sh. Says "flush" when SQLite's log goes to the disk, which takes 5 ms
// here, and "early" when an object answers while the disk lacks some of the log. Says "synced" for every file.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int missing;

static char is_log[65536];

static int opened(int fd, const char *path) {
    size_t n = strlen(path);
    if (fd >= 0) is_log[fd] = n > 4 && !strcmp(path + n - 4, "-wal");
    return fd;
}
int open(const char *path, int flags, ...) {
    va_list rest;
    va_start(rest, flags);
    int mode = va_arg(rest, int);
    va_end(rest);
    return opened(((int (*)(const char *, int, ...))dlsym(RTLD_NEXT, "open"))(path, flags, mode), path);
}
int openat(int dir, const char *path, int flags, ...) {
    va_list rest;
    va_start(rest, flags);
    int mode = va_arg(rest, int);
    va_end(rest);
    return opened(((int (*)(int, const char *, int, ...))dlsym(RTLD_NEXT, "openat"))(dir, path, flags, mode), path);
}

static int flushed(const char *name, int fd) {
    fputs("synced\n", stderr);
    if (is_log[fd]) {
        usleep(5000);
        missing = 0;
        fputs("flush\n", stderr);
    }
    return ((int (*)(int))dlsym(RTLD_NEXT, name))(fd);
}
int fsync(int fd) { return flushed("fsync", fd); }
int fdatasync(int fd) { return flushed("fdatasync", fd); }

ssize_t pwrite(int fd, const void *bytes, size_t n, off_t at) {
    if (is_log[fd]) missing = 1;
    return ((ssize_t (*)(int, const void *, size_t, off_t))dlsym(RTLD_NEXT, "pwrite"))(fd, bytes, n, at);
}

ssize_t send(int fd, const void *bytes, size_t n, int flags) {
    // The answer of a Worker has a status. It may be about something else.
    if (missing && memmem(bytes, n, "\"t\":\"res\"", 9) && !memmem(bytes, n, "\"status\"", 8)) fputs("early\n", stderr);
    return ((ssize_t (*)(int, const void *, size_t, int))dlsym(RTLD_NEXT, "send"))(fd, bytes, n, flags);
}
