/* Paths here are relative to /data. Refuse links even when another process replaces a
 * component while the operation runs. The fallback keeps a descriptor to each parent. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

/* From linux/openat2.h, which a build with musl does not have. */
struct how { uint64_t flags, mode, resolve; };
enum { NO_SYMLINKS = 4, BENEATH = 8 };

static int beneath(int root, const char *path, int flags, unsigned mode, int make_dirs) {
    if (*path == '/' || !strcmp(path, "..") || !strncmp(path, "../", 3) ||
        strstr(path, "/../") || (strlen(path) >= 3 && !strcmp(path + strlen(path) - 3, "/.."))) {
        errno = EINVAL;
        return -1;
    }
    flags |= O_NOFOLLOW | O_CLOEXEC;
    struct how how = {.flags = flags, .mode = flags & O_CREAT ? mode : 0,
                           .resolve = BENEATH | NO_SYMLINKS};
    int fd = syscall(SYS_openat2, root, path, &how, sizeof how);
    if (fd >= 0 || (errno != ENOSYS && !(make_dirs && errno == ENOENT))) return fd;

    char copy[PATH_MAX];
    if (strlen(path) >= sizeof copy) { errno = ENAMETOOLONG; return -1; }
    strcpy(copy, path);
    char *rest = copy;
    int parent = root;
    while (rest) {
        char *name = strsep(&rest, "/");
        if (!*name || !strcmp(name, ".") || !strcmp(name, "..")) { errno = EINVAL; break; }
        int options = rest ? O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC : flags;
        fd = openat(parent, name, options, mode);
        if (fd < 0 && make_dirs && errno == ENOENT) {
            if (mkdirat(parent, name, 0777) && errno != EEXIST) break;
            fd = openat(parent, name, options, mode);
        }
        if (fd < 0) break;
        if (parent != root) close(parent);
        if (!rest) return fd;
        parent = fd;
    }
    int error = errno;
    if (parent != root) close(parent);
    errno = error;
    return -1;
}

int blade_open_beneath(const char *path, int flags, unsigned mode, int make_dirs) {
    int root = open("/data", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (root < 0) return -1;
    int fd = beneath(root, path, make_dirs ? O_RDONLY | O_DIRECTORY : flags, mode, make_dirs);
    int error = errno;
    close(root);
    errno = error;
    return fd;
}
