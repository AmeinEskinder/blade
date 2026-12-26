# SQL against SQLite, WebSockets and TCP.
echo "# sql"
crash
tests/sql/run.py "$port" 1 10 || failed=1

echo "# sockets"
fresh tests/apps/sockets
python3 tests/sockets.py "$port" --hibernate || failed=1

echo "# tcp"
crash
PORT="$port" tests/tcp/run.sh || failed=1

echo "# inbound TLS"
PORT="$port" tests/tls/run.sh || failed=1

echo "# binding sockets"
fresh tests/apps/network
check_app "binding sockets" ""

echo "# IPv6"
. tests/tcp/cert.sh
mkfifo "$work/ports"
node tests/ipv6.mjs "$work/srv.pem" "$work/srv.key" >"$work/ports" &
server=$!
ports=$(head -1 "$work/ports")
if ! jq -e '.http and .https and .tcp and .http4 and .tcp4' <<<"$ports" >/dev/null || [[ -z $ports ]]; then
    echo "FAIL  IPv6 servers did not start"
    failed=1
else
    query=$(jq -rn --arg ports "$ports" '$ports | @uri')
    tcp=$(jq -r .tcp <<<"$ports")
    fresh tests/apps/network --allow-fetch '*' --allow-connect '*:*'
    check_app "public-only IPv6" "denied?ports=$query"
    http=$(jq -r .http <<<"$ports")
    SSL_CERT_FILE="$work/ca.pem" fresh tests/apps/network --allow-fetch '*' --allow-fetch "[::1]:$http"
    check_app "IPv6 port rules" "restricted?ports=$query"
    SSL_CERT_FILE="$work/ca.pem" fresh tests/apps/network --allow-fetch '[::1]' --allow-fetch localhost \
        --allow-connect "[::1]:$tcp" --allow-connect "localhost:$tcp"
    check_app "IPv6" "allowed?ports=$query"
fi
