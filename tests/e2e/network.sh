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
