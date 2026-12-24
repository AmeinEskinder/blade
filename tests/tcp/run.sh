#!/usr/bin/env bash
# Tests cloudflare:sockets, node:net, node:tls and outgoing WebSockets against local servers.
set -euo pipefail
cd "$(dirname "$0")/../.."
port=${PORT:-8902}
work=$(mktemp -d)
failed=0
front=""
srv_pid=""

cleanup() {
    if [[ -n $front ]]; then
        kill -9 "$front" 2>/dev/null || true
        wait "$front" 2>/dev/null || true
    fi
    if [[ -n $srv_pid ]]; then
        kill "$srv_pid" 2>/dev/null || true
        wait "$srv_pid" 2>/dev/null || true
    fi
    rm -rf "$work"
}
trap cleanup EXIT

# Generate a test CA and a leaf certificate for localhost / 127.0.0.1.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$work/ca.key" -out "$work/ca.pem" -days 2 -subj "/CN=BladeTestCA" 2>/dev/null
cat >"$work/ext.cnf" <<'EOF'
subjectAltName = DNS:localhost, IP:127.0.0.1
basicConstraints = CA:FALSE
keyUsage = digitalSignature
extendedKeyUsage = serverAuth
EOF
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$work/srv.key" -out "$work/srv.csr" -subj "/CN=localhost" 2>/dev/null
openssl x509 -req -in "$work/srv.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial \
    -out "$work/srv.pem" -days 2 -extfile "$work/ext.cnf" 2>/dev/null

# Start Node test servers and read their assigned ports.
mkfifo "$work/ports.fifo"
node tests/tcp/server.mjs "$work/srv.pem" "$work/srv.key" >"$work/ports.fifo" &
srv_pid=$!
ports=$(head -1 "$work/ports.fifo")
rm -f "$work/ports.fifo"

echo_p=$(jq -r .echo <<<"$ports")
half_p=$(jq -r .half <<<"$ports")
slow_p=$(jq -r .slowRead <<<"$ports")
reset_p=$(jq -r .reset <<<"$ports")
big_p=$(jq -r .bigSend <<<"$ports")
idle_p=$(jq -r .idle <<<"$ports")
tls_p=$(jq -r .tls <<<"$ports")
stls_p=$(jq -r .startTls <<<"$ports")
enc_ports=$(jq -rn --arg p "$ports" '$p | @uri')

start() {
    if [[ -n $front ]]; then
        kill -9 "$front" 2>/dev/null || true
        wait "$front" 2>/dev/null || true
    fi
    rm -rf "$work/data"
    ./bin/blade serve tests/tcp --port "$port" --data "$work/data" "$@" >>"$work/log" 2>&1 &
    front=$!
    for _ in $(seq 200); do
        curl -s -o /dev/null "http://127.0.0.1:$port/denied?port=1" && return
        kill -0 "$front" 2>/dev/null || break
        sleep 0.05
    done
    echo "blade did not start"; cat "$work/log"; exit 1
}

check() {
    if [[ $2 == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1"; echo "      got:  $2"; echo "      want: $3"; failed=1; fi
}

check_json() {
    local name=$1 url=$2
    local answer
    answer=$(curl -s -m 30 "$url" || true)
    if ! jq -e 'type == "object" and length > 0' >/dev/null 2>&1 <<<"$answer"; then
        check "$name" "$answer" "json object"
        return
    fi
    while IFS=$'\t' read -r k v; do check "$name: $k" "$v" ok; done < <(jq -r 'to_entries[] | [.key, .value] | @tsv' <<<"$answer")
}

# 1. Without --allow-connect, nothing connects and hint is included.
start
check "no allow-connect" "$(curl -s -m 10 "http://127.0.0.1:$port/denied?port=$echo_p")" \
    "Error: proxy request failed, cannot connect to the specified address (start blade with --allow-connect HOST:PORT)"

# 2. Wildcard *:* still blocks loopback.
start --allow-connect '*:*'
check "wildcard blocks loopback" "$(curl -s -m 10 "http://127.0.0.1:$port/denied?port=$echo_p")" \
    "Error: proxy request failed, cannot connect to the specified address"

# 3. Allow specific ports, without test CA -> TLS cert must fail verification.
start --allow-connect "127.0.0.1:$echo_p" \
    --allow-connect "127.0.0.1:$half_p" \
    --allow-connect "127.0.0.1:$slow_p" \
    --allow-connect "127.0.0.1:$reset_p" \
    --allow-connect "127.0.0.1:$big_p" \
    --allow-connect "127.0.0.1:$idle_p" \
    --allow-connect "127.0.0.1:$tls_p" \
    --allow-connect "127.0.0.1:$stls_p" \
    --allow-connect "127.0.0.1:1"
check_json "tcp" "http://127.0.0.1:$port/?ports=$enc_ports"
check "wrong port refused" "$(curl -s -m 10 "http://127.0.0.1:$port/denied?port=2")" \
    "Error: proxy request failed, cannot connect to the specified address (start blade with --allow-connect 127.0.0.1:2)"
check "untrusted TLS refused" "$(curl -s -m 10 "http://127.0.0.1:$port/tls-fail?ports=$enc_ports" | grep -c '^Error: TLS')" 1

# 4. DO with open socket does not hibernate.
check "do open" "$(curl -s -m 10 "http://127.0.0.1:$port/do/open?port=$idle_p")" open
sleep 12
check "do stayed awake" "$(curl -s -m 10 "http://127.0.0.1:$port/do/ping")" kept
check "do closed" "$(curl -s -m 10 "http://127.0.0.1:$port/do/close")" closed

# 5. WebSockets to other servers, under the rules of `fetch`.
start --allow-fetch 127.0.0.1
check_json "ws" "http://127.0.0.1:$port/ws-out?ports=$enc_ports"
check "ws: a host that is not allowed" "$(curl -s -m 10 "http://127.0.0.1:$port/ws-denied?host=localhost" | grep -c 'start blade with --allow-fetch localhost')" 1
start --allow-fetch '*'
check "ws: a wildcard blocks loopback" "$(curl -s -m 10 "http://127.0.0.1:$port/ws-denied?host=127.0.0.1" | grep -c 'Network connection lost\|not allowed')" 1

# 6. With test CA via SSL_CERT_FILE -> TLS and STARTTLS succeed, wrong hostname fails.
SSL_CERT_FILE="$work/ca.pem" start \
    --allow-connect "127.0.0.1:$tls_p" \
    --allow-connect "127.0.0.1:$stls_p"
check_json "tls-ok" "http://127.0.0.1:$port/tls-ok?ports=$enc_ports"
check_json "starttls" "http://127.0.0.1:$port/starttls?ports=$enc_ports"
check_json "tls-bad-host" "http://127.0.0.1:$port/tls-bad-host?ports=$enc_ports"
check_json "node-tls" "http://127.0.0.1:$port/node-tls?ports=$enc_ports"

if [[ $failed != 0 ]]; then
    echo "--- log"
    tail -60 "$work/log"
fi
exit $failed
