// Loaded into the processes of BLADE by tests/flush.sh. Says "flush" when SQLite's log goes to the disk, which takes 5 ms
// here, and "early" when an object answers while the disk lacks some of the log. Says "synced" for every file.
//
// Every file below the data directory opens with the system call `openat2`, or `openat` where the kernel has none,
// so those say which descriptors hold a log.
// The cell has no descriptor above its limit of files.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/socket.h>
#include <unistd.h>

static int missing;

static char is_log[4096];

static int opened(int fd, const char *path) {
    if (fd >= 0 && fd < 4096) {
        size_t n = strlen(path);
        is_log[fd] = n > 4 && !strcmp(path + n - 4, "-wal");
    }
    return fd;
}

long syscall(long number, ...) {
    va_list rest;
    va_start(rest, number);
    long a[6];
    for (int i = 0; i < 6; i++) a[i] = va_arg(rest, long);
    va_end(rest);
    long result = ((long (*)(long, ...))dlsym(RTLD_NEXT, "syscall"))(number, a[0], a[1], a[2], a[3], a[4], a[5]);
    return number == SYS_openat2 ? opened(result, (const char *)a[1]) : result;
}

int openat(int dirfd, const char *path, int flags, ...) {
    va_list rest;
    va_start(rest, flags);
    int mode = va_arg(rest, int);
    va_end(rest);
    return opened(((int (*)(int, const char *, int, ...))dlsym(RTLD_NEXT, "openat"))(dirfd, path, flags, mode), path);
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
