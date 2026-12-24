/* What Blood's library cannot do with descriptors: keep one open for a process that is started, send
 * one to a process that runs, and open one again. A message is one byte that says what the descriptor is, and the
 * descriptor. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

union control { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; };

int blade_inherit(int fd) { return fcntl(fd, F_SETFD, 0); }

int blade_give(int link, uint8_t what, int fd) {
    union control control = {0};
    struct iovec body = {&what, 1};
    struct msghdr message = {.msg_iov = &body, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof control};
    struct cmsghdr *head = CMSG_FIRSTHDR(&message);
    head->cmsg_level = SOL_SOCKET;
    head->cmsg_type = SCM_RIGHTS;
    head->cmsg_len = CMSG_LEN(sizeof fd);
    memcpy(CMSG_DATA(head), &fd, sizeof fd);
    ssize_t n;
    /* One who does not read must not hold this process up. */
    do n = sendmsg(link, &message, MSG_NOSIGNAL | MSG_DONTWAIT); while (n < 0 && errno == EINTR);
    return n < 0 ? -1 : 0;
}

/* The error output of this process and its children, if that is a terminal, is only for writing from
 * now on. A terminal gives everyone the same descriptor, from which one can read what is typed. */
int blade_unread_terminal(void) {
    if (!isatty(STDERR_FILENO)) return 0;
    int fd = open("/proc/self/fd/2", O_WRONLY | O_NOCTTY | O_CLOEXEC);
    if (fd < 0) return -1;
    int moved = dup2(fd, STDERR_FILENO);
    close(fd);
    return moved < 0 ? -1 : 0;
}

/* The descriptor times 256 plus the byte. Does not wait. */
int64_t blade_take(int link) {
    uint8_t what = 0;
    union control control = {0};
    struct iovec body = {&what, 1};
    struct msghdr message = {.msg_iov = &body, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof control};
    ssize_t n;
    do n = recvmsg(link, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC); while (n < 0 && errno == EINTR);
    if (n < 0) return -1;
    struct cmsghdr *head = CMSG_FIRSTHDR(&message);
    int fd;
    if (n == 0 || head == NULL || head->cmsg_level != SOL_SOCKET || head->cmsg_type != SCM_RIGHTS || head->cmsg_len != CMSG_LEN(sizeof fd)) {
        errno = EPIPE;
        return -1;
    }
    memcpy(&fd, CMSG_DATA(head), sizeof fd);
    return (int64_t)fd << 8 | what;
}
