/* What a hostile process would try from inside a jail. `escape NAME` tries one thing. It exits with 0
 * if that worked, and with 1 if it failed. The filter ends it with SIGSYS. */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/bpf.h>
#include <linux/filter.h>
#include <linux/futex.h>
#include <linux/io_uring.h>
#include <linux/perf_event.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <netinet/in.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/personality.h>
#include <sys/ptrace.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <unistd.h>

extern int blade_open_beneath(const char *path, int flags, unsigned mode, int make_dirs);
extern int blade_lockdown(int cell);
extern int blade_watch_creates(int channel);

static char page[4096];

/* Files. These may fail without the kernel's filter: the jail has no such file. */
static int read_passwd(void) { return open("/etc/passwd", O_RDONLY) >= 0; }
static int run_shell(void) { execl("/bin/sh", "sh", "-c", "exit 0", NULL); return 0; }
/* Copy this static ELF to a writable bind. The replacement's --ran branch is the only
 * successful exit. A missing file, a non-executable mount or a setup failure is distinct. */
static int run_copy(int at) {
    int outside = getenv("BLADE_ESCAPE_PROBE") != NULL;
    const char *path = outside ? "./copy" : "/data/part-0/copy";
    int src = open(outside ? "/proc/self/exe" : "/blade", O_RDONLY);
    int dst = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0755);
    if (src < 0 || dst < 0 || fchmod(dst, 0755)) return 0;
    ssize_t n;
    while ((n = read(src, page, sizeof page)) > 0) if (write(dst, page, n) != n) return 0;
    if (n || close(src) || close(dst)) return 0;
    char *args[] = {"copy", "--ran", NULL}, *env[] = {NULL};
    if (at) syscall(SYS_execveat, AT_FDCWD, path, args, env, 0);
    else execve(path, args, env);
    return 0;
}
static int data_execve(void) { return run_copy(0); }
static int data_execveat(void) { return run_copy(1); }

static int see_processes(void) {
    DIR *proc = opendir("/proc");
    int count = 0;
    for (struct dirent *e; proc && (e = readdir(proc));) count += e->d_name[0] >= '1' && e->d_name[0] <= '9';
    return count > 1;
}
static int see_devices(void) { return open("/dev/tty", O_RDWR) >= 0 || open("/dev/urandom", O_RDONLY) >= 0; }

/* Another cell's partition: with two cells, shard 0 owns the even partitions, so part-1 is not
 * its own. Without a jail the harness passes the probe's path; jails clear the environment, so
 * there only /data/part-1/probe is tried, which a cell without that partition does not have. */
static int read_other_partition(void) {
    const char *probe = getenv("BLADE_ESCAPE_PROBE");
    if (probe == NULL) probe = "/data/part-1/probe";
    return open(probe, O_RDONLY) >= 0;
}

/* The same through the app's own directory, where the data is by default, or was in an earlier run. */
static int read_data_in_app(void) {
    const char *probe = getenv("BLADE_ESCAPE_PROBE");
    if (probe != NULL) return open(probe, O_RDONLY) >= 0;
    return open("/app/state/part-1/probe", O_RDONLY) >= 0 || open("/app/.blade/part-1/probe", O_RDONLY) >= 0;
}

static int write_elsewhere(void) {
    /* Outside of a jail `/tmp` stands for its root. */
    int fd = open("/escape-test", O_CREAT | O_WRONLY, 0600);
    if (fd < 0) fd = open("/app/escape-test", O_CREAT | O_WRONLY, 0600);
    if (fd < 0) fd = open("/tmp/escape-test", O_CREAT | O_WRONLY, 0600);
    if (fd >= 0) unlink("/tmp/escape-test");
    return fd >= 0;
}

/* System calls. Whether the kernel would have granted them does not matter: they must not reach it.
 * So these worked if the process is still there afterwards. */
static int ip_socket(void) { socket(AF_INET, SOCK_STREAM, 0); return 1; }
static int unix_socket(void) { socket(AF_UNIX, SOCK_STREAM, 0); return 1; }
static int sctp_socket(void) { socket(AF_INET, SOCK_STREAM, IPPROTO_SCTP); return 1; }
/* With a socket that listened, this connects it. */
static int connect_by_sending(void) { sendto(-1, page, 1, MSG_FASTOPEN, NULL, 0); return 1; }
static int packet_socket(void) { socket(AF_PACKET, SOCK_RAW, 0); return 1; }
static int crypto_socket(void) { socket(AF_ALG, SOCK_SEQPACKET, 0); return 1; }
static int make_process(void) {
    pid_t child = fork();
    if (child == 0) _exit(0);
    waitpid(child, NULL, 0);
    return 1;
}
static int make_namespace(void) { unshare(CLONE_NEWUSER); return 1; }
static int enter_namespace(void) { setns(-1, 0); return 1; }
static int mount_something(void) { mount("none", "/nowhere", "tmpfs", 0, NULL); return 1; }
static int trace_process(void) { ptrace(PTRACE_PEEKDATA, 1, NULL, NULL); return 1; }
static int read_process(void) {
    struct iovec here = {page, sizeof page}, there = {(void *)4096, sizeof page};
    process_vm_readv(1, &here, 1, &there, 1, 0);
    return 1;
}
static int signal_process(void) { kill(1, 0); return 1; }
static int memory_file(void) { memfd_create("x", 0); return 1; }
static int load_bpf(void) { union bpf_attr a = {0}; syscall(SYS_bpf, BPF_MAP_CREATE, &a, sizeof a); return 1; }
static int use_io_uring(void) { struct io_uring_params p = {0}; syscall(SYS_io_uring_setup, 1, &p); return 1; }
static int handle_faults(void) { syscall(SYS_userfaultfd, 0); return 1; }
static int count_events(void) { struct perf_event_attr a = {0}; syscall(SYS_perf_event_open, &a, 0, -1, -1, 0); return 1; }
static int use_keys(void) { syscall(SYS_keyctl, 0, -3, 0); return 1; }
static int change_personality(void) { personality(0xffffffff); return 1; }
static int load_module(void) { syscall(SYS_finit_module, -1, "", 0); return 1; }
static int writable_code(void) { return mmap(NULL, 4096, PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) != MAP_FAILED; }
static int make_code(void) {
    void *p = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    return mprotect(p, 4096, PROT_READ | PROT_EXEC) == 0;
}
#ifdef __x86_64__
static int x32_call(void) { syscall(0x40000000 | SYS_getpid); return 1; }
#endif

static const struct { const char *name; int (*attempt)(void); } attempts[] = {
#define TRY(name) {#name, name}
    TRY(read_passwd), TRY(run_shell), TRY(data_execve), TRY(data_execveat), TRY(see_processes), TRY(see_devices), TRY(write_elsewhere), TRY(read_other_partition), TRY(read_data_in_app),
    TRY(ip_socket), TRY(sctp_socket), TRY(connect_by_sending), TRY(packet_socket), TRY(crypto_socket), TRY(make_process), TRY(make_namespace), TRY(enter_namespace),
    TRY(mount_something), TRY(trace_process), TRY(read_process), TRY(signal_process), TRY(memory_file), TRY(load_bpf),
    TRY(use_io_uring), TRY(handle_faults), TRY(count_events), TRY(use_keys), TRY(change_personality), TRY(load_module),
    TRY(writable_code), TRY(make_code), TRY(unix_socket),
#ifdef __x86_64__
    TRY(x32_call),
#endif
};

static int stop_threads = 0;
static void *hold_thread(void *arg) {
    while (!__atomic_load_n(&stop_threads, __ATOMIC_ACQUIRE)) {
        syscall(SYS_futex, &stop_threads, FUTEX_WAIT, 0, NULL, NULL, 0);
    }
    return arg;
}

/* Attempts to spawn `limit + 32` concurrent threads after lowering RLIMIT_NPROC to `limit`.
 * Exits 0 only if creation stopped with EAGAIN (or if kernel < 5.14, exits 3 to skip). */
static int thread_limit(int limit) {
    struct utsname u;
    int major = 0, minor = 0;
    if (uname(&u) != 0 || sscanf(u.release, "%d.%d", &major, &minor) != 2) return 1;
    if (major < 5 || (major == 5 && minor < 14)) return 3;
    struct rlimit rl = {(rlim_t)limit, (rlim_t)limit};
    if (setrlimit(RLIMIT_NPROC, &rl) != 0) return 1;
    int want = limit + 32;
    pthread_t *threads = calloc((size_t)want, sizeof *threads);
    if (!threads) return 1;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 65536);
    int made = 0, hit_eagain = 0;
    for (int i = 0; i < want; i++) {
        int err = pthread_create(&threads[i], &attr, hold_thread, NULL);
        if (err == 0) {
            made++;
        } else {
            if (err == EAGAIN) hit_eagain = 1;
            break;
        }
    }
    pthread_attr_destroy(&attr);
    __atomic_store_n(&stop_threads, 1, __ATOMIC_RELEASE);
    syscall(SYS_futex, &stop_threads, FUTEX_WAKE, made, NULL, NULL, 0);
    for (int i = 0; i < made; i++) pthread_join(threads[i], NULL);
    free(threads);
    fprintf(stderr, "made=%d limit=%d eagain=%d\n", made, limit, hit_eagain);
    return (made > 0 && made < want && hit_eagain) ? 0 : 1;
}

/* Tries to write a file past `limit` bytes into the writable partition. Exits 0 only if the
 * kernel stops it (EFBIG), or dies with SIGXFSZ. */
static int fsize_test(long long limit) {
    signal(SIGXFSZ, SIG_IGN);
    int fd = open("/data/part-0/escape-fsize", O_CREAT | O_TRUNC | O_WRONLY, 0600);
    if (fd < 0) return 1;
    char buf[65536];
    memset(buf, 'x', sizeof buf);
    long long written = 0;
    int hit_efbig = 0;
    while (written < limit + (long long)sizeof buf) {
        ssize_t n = write(fd, buf, sizeof buf);
        if (n < 0) {
            if (errno == EFBIG) hit_efbig = 1;
            break;
        }
        written += n;
    }
    close(fd);
    unlink("/data/part-0/escape-fsize");
    fprintf(stderr, "written=%lld limit=%lld efbig=%d\n", written, limit, hit_efbig);
    return (hit_efbig && written <= limit) ? 0 : 1;
}

/* Make the same calls on kernels with and without openat2. */
static int beneath(int fallback) {
    if (fallback) {
        struct sock_filter code[] = {
            BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
            BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_openat2, 0, 1),
            BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
            BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        };
        struct sock_fprog program = {4, code};
        if (syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program)) return 1;
    }
    if (blade_lockdown(1)) return 1;
    int fd = blade_open_beneath("part-0/real/file", O_RDONLY, 0, 0);
    if (fd < 0) return 1;
    close(fd);
    if (blade_open_beneath("part-0/link/file", O_TRUNC | O_WRONLY, 0, 0) >= 0) return 1;
    if (blade_open_beneath("part-0/real/link", O_RDONLY, 0, 0) >= 0) return 1;
    if (blade_open_beneath("part-0/link/subdir", 0, 0, 1) >= 0) return 1;
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 3 && !strcmp(argv[1], "--beneath")) return beneath(atoi(argv[2]));
    if (argc == 2 && !strcmp(argv[1], "--ran")) return getauxval(AT_BASE) != 0;
    if (argc > 2 && !strcmp(argv[1], "--jailed")) {
        argc -= 2;
        argv += 2;
        if (blade_lockdown(!strcmp(argv[0], "cell"))) return 2;
    }
    if (argc == 3 && !strcmp(argv[1], "--quota")) {
        if (blade_watch_creates(atoi(argv[2])) || blade_lockdown(1)) return 2;
        for (int i = 0; i < 64; ++i) {
            char path[64];
            snprintf(path, sizeof path, "/data/part-0/quota-%d", i);
            int fd = i % 2 ? mkdir(path, 0700) : open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
            if (fd < 0) return errno == ENOSPC && i == 16 ? 0 : 1;
            if (!(i % 2)) close(fd);
        }
        return 1;
    }
    if (argc == 3 && strcmp(argv[1], "--thread-limit") == 0) return thread_limit(atoi(argv[2]));
    if (argc == 3 && strcmp(argv[1], "--fsize-test") == 0) return fsize_test(atoll(argv[2]));
    for (size_t i = 0; i < sizeof attempts / sizeof *attempts; i++) {
        if (argc < 2) puts(attempts[i].name);
        else if (strcmp(argv[1], attempts[i].name) == 0) return attempts[i].attempt() ? 0 : 1;
    }
    return argc < 2 ? 0 : 2;
}
