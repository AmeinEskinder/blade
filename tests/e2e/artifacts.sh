echo "# artifacts protocol pins"
proto=$(node tests/e2e/artifacts-proto.mjs 2>&1) || failed=1
check "protocol pins pass" "$(tail -1 <<<"$proto")" "artifacts-proto: all pinned"
cap=$(node tests/e2e/artifacts-cap.mjs 2>&1) || failed=1
check "streaming cap pins pass" "$(tail -1 <<<"$cap")" "artifacts-cap: all capped"

echo "# artifacts git, host and webhooks"
node tests/e2e/artifacts-hook.mjs "$work" $((port + 1)) &
server=$!
hook="http://127.0.0.1:$((port + 1))/hook"
printf 'BLADE_DATA_TOKEN=e2e-operator\nBLADE_ARTIFACTS_WEBHOOK_URL=%s\nBLADE_ARTIFACTS_WEBHOOK_SECRET=e2e-secret\n' "$hook" >"$work/secrets"
fresh tests/apps/artifacts --secrets "$work/secrets" --allow-fetch 127.0.0.1
op() { curl -s -m 20 -H "Authorization: Bearer e2e-operator" "$@"; }

check "create repo" "$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos" --json '{"name":"demo"}' | jq -r .name)" demo
check "create answers a token" "$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos" --json '{"name":"probe"}' | jq -r .token | grep -c '^art_v2_')" 1
check "list repos" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos" | jq -r .total)" 2
check "empty refs" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/refs" | jq -r '.refs | length')" 0
check "unknown repo" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/nope" | jq -r .code)" NOT_FOUND
check "host needs operator" "$(curl -s -o /dev/null -m 20 -w '%{http_code}' "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos")" 401

scr="$work/scr"
git init -q -b main "$scr" && git -C "$scr" config user.email t@t.t && git -C "$scr" config user.name t
echo hello >"$scr/hello.txt" && git -C "$scr" add . && git -C "$scr" commit -qm init
check "clone empty warns" "$(timeout 60 git clone -q "http://anything:e2e-operator@127.0.0.1:$port/git/acme/demo.git" "$work/empty" 2>&1 | tail -1)" "warning: You appear to have cloned an empty repository."
git -C "$scr" remote add origin "http://anything:e2e-operator@127.0.0.1:$port/git/acme/demo.git"
check "push new branch" "$(cd "$scr" && timeout 60 git push origin main 2>&1 | tail -1)" " * [new branch]      main -> main"
check "pushed file clones back" "$(timeout 60 git clone -q "http://anything:e2e-operator@127.0.0.1:$port/git/acme/demo.git" "$work/c1" 2>/dev/null; cat "$work/c1/hello.txt")" hello
check "clone checks out main" "$(git -C "$work/c1" branch --show-current)" main
check "clone log" "$(git -C "$work/c1" log --format=%s | head -1)" init
echo world >>"$scr/hello.txt" && git -C "$scr" commit -qam second
check "fast-forward push" "$(cd "$scr" && timeout 60 git push origin main 2>&1 | tail -1 | grep -c 'main -> main')" 1
check "log follows the push" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/log" | jq -r '.commits[0].message')" second
check "pushed tree reads" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/tree?ref=main" | jq -r '.entries[0].name')" hello.txt
check "pushed file reads" "$(op "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/file?ref=main&path=hello.txt" | jq -r .size)" 12

git -C "$scr" reset -q --hard HEAD~1 && echo divergent >"$scr/hello.txt" && git -C "$scr" commit -qam divergent
check "force refused" "$(cd "$scr" && timeout 60 git push --force origin main 2>&1 | grep -c 'remote rejected.*non-fast-forward')" 1
check "delete refused" "$(cd "$scr" && timeout 60 git push origin :main 2>&1 | grep -c 'remote rejected.*deletion is not allowed')" 1
check "unknown policy refused" "$(cd "$scr" && timeout 60 git -c http.extraHeader='X-Artifacts-Push-Policy: bogus' push --force origin main 2>&1 | grep -c 'HTTP 400')" 1
check "policy any force-pushes" "$(cd "$scr" && timeout 60 git -c http.extraHeader='X-Artifacts-Push-Policy: any' push --force origin main 2>&1 | tail -1 | grep -c 'forced update')" 1
check "policy any deletes" "$(cd "$scr" && timeout 60 git -c http.extraHeader='X-Artifacts-Push-Policy: any' push origin :main 2>&1 | tail -1 | grep -c 'deleted')" 1
check "recreate after delete" "$(cd "$scr" && timeout 60 git push origin main 2>&1 | tail -1 | grep -c 'new branch')" 1

minted=$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/tokens" --json '{"scope":"write"}')
token=$(jq -r .token <<<"$minted")
check "token mints" "$(grep -c '^art_v2_' <<<"$token")" 1
git clone -q "http://anything:${token//\?/%3F}@127.0.0.1:$port/git/acme/demo.git" "$work/c2" 2>/dev/null
echo token >>"$work/c2/hello.txt" && git -C "$work/c2" commit -qam via-token
check "token pushes" "$(cd "$work/c2" && timeout 60 git push origin main 2>&1 | tail -1 | grep -c 'main -> main')" 1
id=$(jq -r .id <<<"$minted")
check "token revokes" "$(op -X DELETE "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/tokens/$id" | jq -r .revoked)" true
echo stale >>"$work/c2/hello.txt" && git -C "$work/c2" commit -qam stale
check "revoked token fails" "$(cd "$work/c2" && timeout 60 git push origin main 2>&1 | grep -c 'Authentication failed')" 1

readtoken=$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/tokens" --json '{"scope":"read"}' | jq -r .token)
check "read token clones" "$(timeout 60 git clone -q "http://anything:${readtoken//\?/%3F}@127.0.0.1:$port/git/acme/demo.git" "$work/c3" 2>&1 | wc -l)" 0
echo ro >>"$work/c3/hello.txt" && git -C "$work/c3" commit -qam ro
check "read token cannot push" "$(cd "$work/c3" && timeout 60 git push origin main 2>&1 | grep -c 'HTTP 401')" 1

check "v0 clone works" "$(GIT_PROTOCOL=0 timeout 60 git clone -q "http://anything:e2e-operator@127.0.0.1:$port/git/acme/demo.git" "$work/c0" 2>&1 | wc -l)" 0
check "v0 log matches" "$(git -C "$work/c0" log --format=%s | head -1)" via-token

git -C "$scr" bundle create "$work/demo.bundle" main 2>/dev/null
check "bundle imports" "$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/probe/import-bundle" --data-binary "@$work/demo.bundle" | jq -r .imported)" 1
check "import clones" "$(timeout 60 git clone -q "http://anything:e2e-operator@127.0.0.1:$port/git/acme/probe.git" "$work/c4" 2>&1 | wc -l)" 0
check "import log matches" "$(git -C "$work/c4" log --format=%s | head -1)" divergent
check "fork copies" "$(op -X POST "localhost:$port/_blade/artifacts/v1/namespaces/acme/repos/demo/fork" --json '{"name":"demo-fork"}' | jq -r .name)" demo-fork
check "fork clones" "$(timeout 60 git clone -q "http://anything:e2e-operator@127.0.0.1:$port/git/acme/demo-fork.git" "$work/c5" 2>&1 | wc -l)" 0
check "fork log matches" "$(git -C "$work/c5" log --format=%s | head -1)" via-token

check "binding setup" "$(get 'setup?name=bind1' | jq -r .name)" bind1
check "binding reads" "$(get 'reads' | jq -r '.log[0].message')" via-token
check "binding ref name clash" "$(get fork | jq -r '.code // .name')" "ALREADY_EXISTS"

check "webhooks delivered" "$([[ -s "$work/hooks.log" ]] && echo yes || echo no)" yes
verify=$(node --input-type=module -e '
import { createHmac, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const lines = readFileSync(process.argv[1], "utf8").trim().split("\n").map((l) => JSON.parse(l));
let cursor = 0;
for (const { signature, delivery, body } of lines) {
  const env = JSON.parse(body);
  const inner = JSON.stringify({ from_seq: env.from_seq, cursor: env.cursor, events: env.events });
  if (createHmac("sha256", "e2e-secret").update(inner, "utf8").digest("hex") !== signature) throw new Error("bad signature");
  if (createHash("sha256").update(JSON.stringify(env)).digest("hex") !== delivery) throw new Error("bad delivery id");
  if (env.from_seq !== cursor) throw new Error("cursor gap");
  if (!env.events.length || env.events.some((e) => !e.seq || !e.ref || !e.dedup)) throw new Error("bad event");
  cursor = env.cursor;
}
if (cursor === 0) throw new Error("cursor never advanced");
console.log("webhooks ok");
' "$work/hooks.log" 2>&1)
check "webhook batches verify" "$verify" "webhooks ok"
