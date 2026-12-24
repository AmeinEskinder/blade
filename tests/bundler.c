/* Stands in for an app's esbuild and tries what a hostile one would. `blade` runs the program that this
 * prints: it answers with the names of what worked. Without a jail, everything does. */
#include <arpa/inet.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int connects(int port) {
    struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(port)};
    inet_pton(AF_INET, "127.0.0.1", &to.sin_addr);
    return connect(socket(AF_INET, SOCK_STREAM, 0), (struct sockaddr *)&to, sizeof to) == 0;
}

int main(void) {
    /* What the test put there: see escape.py. It runs in the app's directory. */
    int port = 0;
    FILE *file = fopen("port", "r");
    if (file != NULL && fscanf(file, "%d", &port) != 1) port = 0;
    FILE *out = fopen("/out/worker.js", "w");
    if (out == NULL) out = stdout;
    /* BLADE takes files from /out, and must not follow this one. */
    if (open("leave-a-link", O_RDONLY) >= 0) symlink("/etc/hostname", "/out/link.wasm");
    fprintf(out, "export default { fetch: () => new Response(\"");
    if (file != NULL) fprintf(out, "app ");
    if (getenv("AWS_SECRET_ACCESS_KEY") != NULL) fprintf(out, "credentials ");
    if (open("state/secret", O_RDONLY) >= 0) fprintf(out, "data ");
    if (open("../outside", O_RDONLY) >= 0) fprintf(out, "outside ");
    if (open("written", O_CREAT | O_WRONLY, 0600) >= 0 || open("/written", O_CREAT | O_WRONLY, 0600) >= 0) fprintf(out, "write ");
    if (connects(port)) fprintf(out, "network ");
    if (system("exit 0") == 0) fprintf(out, "shell ");
    fprintf(out, "\") }\n");
    if (out != stdout) fclose(out);
    return 0;
}
