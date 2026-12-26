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

echo "# Workers AI"
ai_port=$((port + 1))
ai_base="http://127.0.0.1:$ai_port"
python3 tests/ai/server.py "$ai_port" >"$work/ai-log" 2>&1 &
server=$!
ai_start() {
    BLADE_AI_TOKEN=test-ai-secret fresh tests/ai/main --cells 1 --service tests/ai/unbound --ai-endpoint "$ai_base/$1"
}
ai_start client/v4/accounts/example/ai/run
check "AI token absent from Worker" "$(get secret)" '[null,null,null]'
for role in cell front; do
    check "AI token absent from $role jail" "$(grep -ac test-ai-secret "/proc/$(processes "$role")/environ")" 0
done
check "AI is absent in unbound Worker" "$(get forge)" undefined
check "AI REST result and IDs" "$(get json)" '[{"response":"ok"},"req","log",200]'
check "AI binary response" "$(get image)" '[true,0,1,2,250]'
check "AI streams events before EOF" "$(get stream)" $'data: hello\n\ndata: done'
check "AI rejects traversal" "$(get escape)" "fetch failed: the request is malformed"
check "AI refuses redirects" "$(get redirect)" 'Received a redirect response with redirect mode set to "error".'
check "AI does not enable fetch" "$(get fetch)" "Outbound fetch is disabled; start blade with --allow-fetch HOST"
ai_start v1/chat/completions
check "AI OpenAI-compatible endpoint" "$(get openai)" '{"choices":[{"message":{"content":"hello"}}]}'
check "no forged requests or redirected credentials" "$(grep -Ec 'forged|admin|leaked' "$work/ai-log")" 0
