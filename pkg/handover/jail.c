/* bwrap must still exec /blade. Stack these restrictions as soon as the loader has finished,
 * before a role reads its link, loads an app or starts threads. */
#define _GNU_SOURCE
#include <stdint.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

/* From linux/filter.h and linux/seccomp.h, which a build with musl does not have. */
struct instruction { uint16_t code; uint8_t yes, no; uint32_t k; };
struct program { uint16_t length; struct instruction *code; };
enum { SET_MODE_FILTER = 1, NUMBER = 0, THIRD_ARGUMENT = 32 };

#define LOAD(at) {0x20, 0, 0, at}
#define IS(n, yes, no) {0x15, yes, no, n}
#define HAS(bits, yes, no) {0x45, yes, no, bits}
#define ALLOW {0x06, 0, 0, 0x7fff0000}
#define KILL {0x06, 0, 0, 0x80000000}
#define DENY(n) IS(SYS_##n, 0, 1), KILL

int blade_lockdown(void) {
    struct instruction code[] = {
        LOAD(NUMBER),
        DENY(execve), DENY(execveat), DENY(seccomp),
        IS(SYS_mmap, 1, 0), IS(SYS_mprotect, 0, 2),
        LOAD(THIRD_ARGUMENT), HAS(PROT_EXEC, 1, 0),
        ALLOW, KILL,
    };
    struct program program = {sizeof code / sizeof *code, code};
    return syscall(SYS_seccomp, SET_MODE_FILTER, 0, &program);
}
