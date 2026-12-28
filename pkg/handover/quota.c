/* Only keeper holds these descriptors. Each cell and fleet hands keeper a seccomp listener
 * before doing any work. The listeners share one budget across restarts and during shutdown. */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

extern int64_t blade_take(int link);

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int root = -1, replicas;
static uint64_t limit, left;

/* Stop at the cap, even on a directory full of empty files. Never descend through a link.
 * Without a bucket only the 16 partition binds are writable. */
static int count(int fd, unsigned depth, uint64_t *remaining) {
    DIR *dir = fdopendir(fd);
    if (!dir) { close(fd); return -1; }
    int result = -1;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(dir);
        if (!entry) { if (!errno) result = 0; break; }
        const char *name = entry->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
        if (!depth && !replicas && (strlen(name) != 6 || strncmp(name, "part-", 5) || !strchr("0123456789abcdef", name[5]))) continue;
        if (!*remaining) break;
        --*remaining;
        struct stat st;
        if (fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW)) {
            if (errno == ENOENT) continue;
            break;
        }
        if (S_ISDIR(st.st_mode)) {
            if (depth >= 64) break;
            int child = openat(fd, name, O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW);
            if (child < 0 && errno == ENOENT) continue;
            if (child < 0 || count(child, depth + 1, remaining)) break;
        } else if (!S_ISREG(st.st_mode) || st.st_nlink != 1) break;
    }
    closedir(dir);
    return result;
}

/* Every potential creation spends one slot, including failed attempts. Recount periodically
 * to reclaim deletions, with headroom on filesystems that have a fixed inode supply. */
static int recount(void) {
    uint64_t remaining = limit;
    struct statvfs space;
    int fd = openat(root, ".", O_RDONLY | O_CLOEXEC | O_DIRECTORY);
    if (fd < 0 || count(fd, 0, &remaining) || fstatvfs(root, &space)) return -1;
    if (space.f_files) {
        uint64_t spare = space.f_favail > 256 ? space.f_favail - 256 : 0;
        if (spare < remaining) remaining = spare;
    }
    left = remaining < 4096 ? remaining : 4096;
    return left ? 0 : -1;
}

int blade_quota_init(const char *path, uint64_t max_entries, int replicated) {
    root = open(path, O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW);
    limit = max_entries;
    replicas = replicated;
    return recount();
}

static int readable(int fd) {
    struct pollfd p = {.fd = fd, .events = POLLIN};
    int rc;
    do rc = poll(&p, 1, -1); while (rc < 0 && errno == EINTR);
    return rc > 0 && (p.revents & POLLIN);
}

static void *monitor(void *arg) {
    int channel = (intptr_t)arg;
    int64_t message = readable(channel) ? blade_take(channel) : -1;
    close(channel);
    if (message < 0) return NULL;
    int fd = message >> 8;
    while (readable(fd)) {
        struct seccomp_notif request = {0};
        if (ioctl(fd, SECCOMP_IOCTL_NOTIF_RECV, &request)) {
            if (errno == EINTR || errno == ENOENT) continue;
            break;
        }
        struct seccomp_notif_resp reply = {.id = request.id};
        pthread_mutex_lock(&lock);
        if (left || !recount()) {
            --left;
            reply.flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE;
        } else reply.error = -ENOSPC;
        pthread_mutex_unlock(&lock);
        if (ioctl(fd, SECCOMP_IOCTL_NOTIF_SEND, &reply) && errno != ENOENT) break;
    }
    close(fd);
    return NULL;
}

/* The caller closes the inheritable end immediately after spawn. If the child never starts,
 * the peer sees EOF. Once started, the kernel hangs up the listener when the jail ends. */
int blade_quota_channel(void) {
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair)) return -1;
    pthread_t thread;
    if (fcntl(pair[1], F_SETFD, 0) || pthread_create(&thread, NULL, monitor, (void *)(intptr_t)pair[0])) {
        close(pair[0]);
        close(pair[1]);
        return -1;
    }
    pthread_detach(thread);
    return pair[1];
}
