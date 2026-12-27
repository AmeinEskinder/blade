// load PORT CONNECTIONS SECONDS|xN PATH...
// Asks for the paths in turn, one request at a time on each connection, for so many seconds or each path N times. A path that
// starts with /ws/ opens a WebSocket instead, whose 32-byte messages have to come back. Writes how long each answer took to the
// standard output, in ns as 32-bit numbers, and a summary to the standard error.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/tcp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <time.h>
#include <unistd.h>

#define MOST 50000000
#define FRAME 34 // of a server, with 32 bytes

struct connection {
    int fd, is_ws, is_open, n;
    char in[65536];
    uint64_t asked;
};

static char **paths;
static int path_count;
static uint64_t next_path;

static uint64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000000ull + t.tv_nsec;
}

static void die(const char *what) {
    perror(what);
    exit(1);
}

static void ask(struct connection *c) {
    char out[512];
    int n;
    if (c->is_ws && c->is_open) {
        unsigned char frame[38] = {0x81, 0x80 | 32};
        memset(frame + 6, 'x', 32);
        n = sizeof frame;
        memcpy(out, frame, n);
    } else {
        const char *upgrade = c->is_ws ? "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n"
                                         "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" : "";
        n = snprintf(out, sizeof out, "GET %s HTTP/1.1\r\nHost: x\r\n%s\r\n", paths[next_path++ % path_count], upgrade);
    }
    c->n = 0;
    c->asked = now();
    if (send(c->fd, out, n, MSG_NOSIGNAL) != n) die("send");
}

// Whether the whole answer is there. Any but 200, or 101 for a WebSocket, ends the run.
static int is_whole(struct connection *c) {
    c->in[c->n] = 0;
    if (c->is_ws && c->is_open) return c->n >= FRAME;
    char *end = strstr(c->in, "\r\n\r\n");
    if (!end) return 0;
    if (memcmp(c->in + 9, c->is_ws ? "101" : "200", 3)) {
        fprintf(stderr, "%.300s\n", c->in);
        exit(1);
    }
    if (c->is_ws) return 1;
    int head = end + 4 - c->in;
    char *length = strcasestr(c->in, "content-length:");
    if (length && length < end) return c->n >= head + atoi(length + 15);
    return c->n >= head + 5 && !memcmp(c->in + c->n - 5, "0\r\n\r\n", 5);
}

int main(int argc, char **argv) {
    if (argc < 5) return 2;
    int count = atoi(argv[2]), poller = epoll_create1(0), live = 0;
    paths = argv + 4;
    path_count = argc - 4;
    uint64_t most = argv[3][0] == 'x' ? strtoull(argv[3] + 1, 0, 10) * path_count : UINT64_MAX, sent = 0, done = 0;
    uint32_t *took = malloc(MOST * sizeof *took);
    struct connection *all = calloc(count, sizeof *all);
    struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(atoi(argv[1])), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    for (int i = 0; i < count; i++) {
        struct connection *c = &all[i];
        int one = 1;
        c->fd = socket(AF_INET, SOCK_STREAM, 0);
        c->is_ws = !strncmp(paths[0], "/ws/", 4);
        if (connect(c->fd, (void *)&to, sizeof to)) die("connect");
        setsockopt(c->fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
        fcntl(c->fd, F_SETFL, O_NONBLOCK);
        epoll_ctl(poller, EPOLL_CTL_ADD, c->fd, &(struct epoll_event){.events = EPOLLIN, .data.ptr = c});
    }
    uint64_t begin = now(), end = most == UINT64_MAX ? begin + (uint64_t)(atof(argv[3]) * 1e9) : UINT64_MAX;
    for (int i = 0; i < count && sent < most; i++, sent++, live++) ask(&all[i]);
    while (live) {
        struct epoll_event events[64];
        int n = epoll_wait(poller, events, 64, 30000);
        if (n == 0) {
            fprintf(stderr, "no answer for 30 s\n");
            return 1;
        }
        for (int i = 0; i < n; i++) {
            struct connection *c = events[i].data.ptr;
            int got = recv(c->fd, c->in + c->n, sizeof c->in - 1 - c->n, 0);
            if (got < 0 && errno == EAGAIN) continue;
            if (got <= 0) die("recv");
            c->n += got;
            if (!is_whole(c)) continue;
            uint64_t at = now();
            if (c->is_ws && !c->is_open) c->is_open = 1;
            else if (done < MOST) took[done++] = at - c->asked < UINT32_MAX ? at - c->asked : UINT32_MAX;
            if (at < end && sent < most) {
                ask(c);
                sent++;
            } else live--;
        }
    }
    fprintf(stderr, "{\"n\":%lu,\"secs\":%.4f}\n", done, (now() - begin) / 1e9);
    if (fwrite(took, sizeof *took, done, stdout) != done || fflush(stdout)) die("write");
}
