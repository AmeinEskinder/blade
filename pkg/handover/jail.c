/* bwrap must still exec /blade. Stack these restrictions as soon as the loader has finished,
 * before a role reads its link, loads an app or starts threads. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

extern int blade_give(int link, uint8_t what, int fd);

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define IS(n, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, n, yes, no)
#define RETURN(action) BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_##action)
#define DENY(n) IS(SYS_##n, 0, 1), RETURN(KILL_PROCESS)
#define WATCH(n) IS(SYS_##n, 0, 1), RETURN(USER_NOTIF)
#define WATCH_OPEN(n, arg) IS(SYS_##n, 0, 3), LOAD(args[arg]), \
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, O_CREAT | (O_TMPFILE & ~O_DIRECTORY), 0, 1), RETURN(USER_NOTIF)

/* The first filter checks the architecture. Every call that could allocate an inode costs
 * one reservation, even openat2 whose flags are behind a pointer. Never inspect a jailed
 * process's memory and then let it issue a different request. */
int blade_watch_creates(int channel) {
    struct sock_filter code[] = {
        LOAD(nr),
#ifdef SYS_mkdir
        WATCH(mkdir),
#endif
        WATCH(mkdirat), WATCH(openat2),
#ifdef SYS_open
        WATCH_OPEN(open, 1),
#endif
        WATCH_OPEN(openat, 2),
        RETURN(ALLOW),
    };
    struct sock_fprog program = {sizeof code / sizeof *code, code};
    int listener = syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &program);
    if (listener < 0) return -1;
    int result = blade_give(channel, 0, listener);
    close(listener);
    close(channel);
    return result;
}

int blade_lockdown(int cell) {
    struct sock_filter code[] = {
        LOAD(nr),
        DENY(execve), DENY(execveat), DENY(seccomp),
        /* A cell could send descriptors only to hand off the notification socket. */
        IS(SYS_sendmsg, 0, 1), BPF_STMT(BPF_RET | BPF_K, cell ? SECCOMP_RET_KILL_PROCESS : SECCOMP_RET_ALLOW),
        IS(SYS_mmap, 1, 0), IS(SYS_mprotect, 0, 2),
        LOAD(args[2]), BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, PROT_EXEC, 1, 0),
        RETURN(ALLOW), RETURN(KILL_PROCESS),
    };
    struct sock_fprog program = {sizeof code / sizeof *code, code};
    return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program);
}
