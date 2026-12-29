echo "# OIDC mint"
fresh tests/apps/oidc --cells 1
account=$(cat "$work/data/oidc/account_id")
check "the account file holds 32 hex digits" "${#account}" 32
check "the account file is owner-only" "$(stat -c %a "$work/data/oidc/account_id")" 600
base="/_cello/oidc/accounts/$account"
issuer="http://127.0.0.1:$port$base"

# The token, verified with Node against the served JWKS.
token=$(get token | jq -r .token)
check "getToken answers three dot-separated parts" "$(awk -F. '{print NF}' <<<"$token")" 3
out=$(node --input-type=module -e '
import { createPublicKey, verify } from "node:crypto";
const [origin, base, issuer, audience, token] = process.argv.slice(1);
const discovery = await (await fetch(`${origin}${base}/.well-known/openid-configuration`)).json();
if (discovery.issuer !== issuer) throw new Error("issuer: " + discovery.issuer);
const jwks = await (await fetch(discovery.jwks_uri)).json();
const key = createPublicKey({ key: jwks.keys[0], format: "jwk" });
const [head, payload, sig] = token.split(".");
if (!verify("sha256", Buffer.from(`${head}.${payload}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))) throw new Error("bad signature");
const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
const checks = [
  ["iss", claims.iss === issuer], ["aud", claims.aud === audience],
  ["lifetime", claims.exp - claims.iat === 300 && claims.nbf === claims.iat],
  ["sub", typeof claims.sub === "string" && claims.sub.startsWith("worker:")],
  ["worker", claims.worker_id === "oidc" && claims.version_id === ""],
  ["execution", claims.execution === "deployed" && typeof claims.jti === "string"],
];
for (const [name, ok] of checks) if (!ok) throw new Error("claim " + name);
console.log("claims ok");
' "http://127.0.0.1:$port" "$base" "$issuer" api.example.com "$token" 2>&1)
check "Node verifies the token and its claims" "$out" "claims ok"
check "the key file is owner-only" "$(stat -c %a "$work/data/oidc/keys/es256.json")" 600

# The public documents: discovery, JWKS, HEAD and cache headers.
check "discovery names the issuer" "$(curl -s "localhost:$port$base/.well-known/openid-configuration" | jq -r .issuer)" "$issuer"
check "discovery points at the JWKS" "$(curl -s "localhost:$port$base/.well-known/openid-configuration" | jq -r .jwks_uri)" "$issuer/.well-known/jwks.json"
check "discovery caches for five minutes" "$(curl -s -o /dev/null -D - "localhost:$port$base/.well-known/openid-configuration" | grep -i '^cache-control:' | tr -d '\r')" "cache-control: public, max-age=300"
check "federated discovery names the federated issuer" "$(curl -s "localhost:$port$base/federated/.well-known/openid-configuration" | jq -r .issuer)" "$issuer/federated"
check "JWKS serves the one EC key" "$(curl -s "localhost:$port$base/.well-known/jwks.json" | jq -r '.keys | length | tostring')" 1
check "JWKS key is P-256" "$(curl -s "localhost:$port$base/.well-known/jwks.json" | jq -r '.keys[0].kty + "/" + .keys[0].crv + "/" + .keys[0].alg')" "EC/P-256/ES256"
check "JWKS never caches while RS256 is unserved" "$(curl -s -o /dev/null -D - "localhost:$port$base/.well-known/jwks.json" | grep -i '^cache-control:' | tr -d '\r')" "cache-control: no-cache"
check "HEAD answers the headers without a body" "$(curl -s -I "localhost:$port$base/.well-known/jwks.json" | head -1 | tr -d '\r')" "HTTP/1.1 200 OK"
check "another method is refused" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "localhost:$port$base/.well-known/jwks.json")" 405
check "another account is not this node" "$(curl -s -o /dev/null -w '%{http_code}' "localhost:$port/_cello/oidc/accounts/ffff/.well-known/openid-configuration")" 404

# The fail-closed halves.
check "RS256 stays unserved" "$(get token-rs | jq -r .error)" "env.TOKEN_RS.getToken(): RS256 is not served yet: declare the OIDC binding with alg ES256"
check "an undeclared binding mints nothing" "$(get forged | jq -r .error)" "env.NOPE.getToken() names no oidc_tokens binding"
check "cross-provider fetch is refused" "$(get federated | jq -r .error)" "fetch failed: aws_host_not_allowed: api.openai.com is not an AWS service host"

echo "# federated exchanges"
stub_port=$((port + 2))
stub_log="$work/fed-stub.log"
: >"$stub_log"
python3 tests/federated_stub.py "$stub_port" "$stub_log" &
server=$!
for _ in $(seq 200); do curl -s -o /dev/null "http://127.0.0.1:$stub_port/probe" && break; sleep 0.05; done
BLADE_FEDERATED_TEST_BASE="http://127.0.0.1:$stub_port" fresh tests/apps/oidc --cells 1
# The restart minted a new account: the issuer the JWTs name follows it.
account=$(cat "$work/data/oidc/account_id")
base="/_cello/oidc/accounts/$account"
issuer="http://127.0.0.1:$port$base"

# Each provider exchanges its minted JWT and fetches through the stub.
check "aws fetches through the exchange" "$(get fed-aws | jq -r '.status as $s | "\($s) \(.body | fromjson | .path)"')" "200 /stub-bucket/key"
check "gcp fetches through the exchange" "$(get fed-gcp | jq -r '.status as $s | "\($s) \(.body | fromjson | .path)"')" "200 /stub-bucket/o"
check "anthropic fetches through the exchange" "$(get fed-anthropic | jq -r '.status as $s | "\($s) \(.body | fromjson | .path)"')" "200 /v1/messages"
check "openai fetches through the exchange" "$(get fed-openai | jq -r '.status as $s | "\($s) \(.body | fromjson | .path)"')" "200 /v1/models"
check "gcp target fetches with the id token" "$(get fed-target | jq -r '.status as $s | "\($s) \(.body | fromjson | .path)"')" "200 /run/invoke"

# The provider policy refuses before any exchange happens.
check "a foreign host is refused" "$(get fed-refused | jq -r .error)" "fetch failed: aws_host_not_allowed: example.com is not an AWS service host"
check "an STS host is refused" "$(get fed-refused-sts | jq -r .error)" "fetch failed: aws_host_not_allowed: AWS STS hosts are never reachable through a federated credential binding"
check "refusals reached no endpoint" "$(jq -r 'select(.path | contains("example")) | .path' "$stub_log" | grep -c .)" 0

check "gcp exchanged a JWT" "$(jq -r 'select(.exchange and .path == "/v1/token") | .jwt' "$stub_log" | head -1 | awk -F. '{print NF}')" 3
check "anthropic exchanged a JWT" "$(jq -r 'select(.exchange and .path == "/v1/oauth/token") | .jwt' "$stub_log" | head -1 | awk -F. '{print NF}')" 3
check "openai exchanged a JWT" "$(jq -r 'select(.exchange and .path == "/oauth/token") | .jwt' "$stub_log" | head -1 | awk -F. '{print NF}')" 3

# The stub saw the provider credentials on the authorized requests.
check "aws signs with the exchanged triple" "$(jq -r 'select(.path == "/stub-bucket/key") | .headers.authorization' "$stub_log" | head -1 | grep -c '^AWS4-HMAC-SHA256 Credential=ASIASTUBID/.*/s3/aws4_request, SignedHeaders=.* Signature=[0-9a-f]*$')" 1
check "aws sends the session token" "$(jq -r 'select(.path == "/stub-bucket/key") | .headers["x-amz-security-token"]' "$stub_log" | head -1)" "stub-session-secret"
check "gcp sends the bearer token" "$(jq -r 'select(.path == "/stub-bucket/o") | .headers.authorization' "$stub_log" | head -1)" "Bearer ya29.stub"
check "anthropic sends the bearer token" "$(jq -r 'select(.path == "/v1/messages") | .headers.authorization' "$stub_log" | head -1)" "Bearer sk-ant-oat01-stub"
check "openai sends the bearer token" "$(jq -r 'select(.path == "/v1/models") | .headers.authorization' "$stub_log" | head -1)" "Bearer sk-openai-stub"
check "gcp target sends the id token" "$(jq -r 'select(.path == "/run/invoke") | .headers["x-serverless-authorization"]' "$stub_log" | head -1)" "Bearer idtok.stub"
check "gcp target minted an id token second" "$(jq -r 'select(.exchange and (.path | contains(":generateIdToken"))) | .path' "$stub_log" | grep -c .)" 1

# The second fetch reuses the cached credential: one exchange for two fetches.
check "counted binding fetches twice" "$(get fed-count | jq -r '"\(.first) \(.second)"')" "200 200"
check "one exchange served both fetches" "$(jq -r 'select(.exchange and (.role_arn // "" | endswith(":role/counted"))) | .path' "$stub_log" | grep -c .)" 1

# The exchange transport fails closed: timeout, size cap, redirect.
check "a 6s exchange times out" "$(get fed-timeout | jq -r .error | grep -c 'token exchange request failed')" 1
check "an oversize exchange is refused" "$(get fed-big | jq -r .error)" "fetch failed: aws_unavailable: token exchange response was too large"
check "an exchange redirect is refused" "$(get fed-redir | jq -r .error)" "fetch failed: aws_unavailable: token exchange returned a redirect"

# The stub saw the minted JWTs; Node verifies them against the federated JWKS.
# Every exchange above has happened by now, including the failing ones: the
# stub records before answering.
for role in stub counted slow big redir; do
  jwt=$(jq -r "select(.exchange and (.role_arn // \"\" | endswith(\":role/$role\"))) | .jwt" "$stub_log" | head -1)
  check "aws:$role exchanged a JWT" "$(awk -F. '{print NF}' <<<"$jwt")" 3
  out=$(node --input-type=module -e '
import { createPublicKey, verify } from "node:crypto";
const [origin, base, issuer, jwt] = process.argv.slice(1);
const discovery = await (await fetch(`${origin}${base}/federated/.well-known/openid-configuration`)).json();
if (discovery.issuer !== issuer + "/federated") throw new Error("issuer: " + discovery.issuer);
const jwks = await (await fetch(discovery.jwks_uri)).json();
const key = createPublicKey({ key: jwks.keys[0], format: "jwk" });
const [head, payload, sig] = jwt.split(".");
if (!verify("sha256", Buffer.from(`${head}.${payload}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))) throw new Error("bad signature");
const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
if (claims.iss !== issuer + "/federated") throw new Error("iss");
if (claims.aud !== "sts.amazonaws.com") throw new Error("aud: " + claims.aud);
if (typeof claims.sub !== "string" || !claims.sub.startsWith("worker:")) throw new Error("sub");
console.log("federated jwt ok");
' "http://127.0.0.1:$port" "$base" "$issuer" "$jwt" 2>&1)
  check "Node verifies the aws:$role federated JWT" "$out" "federated jwt ok"
done

# Secrets never reach Blade's logs or a guest: the stub markers stay in the stub.
check "no provider secret in blade log" "$(grep -c 'stub-session-secret\|stub-aws-secret\|sk-ant-oat01-stub\|sk-openai-stub\|ya29.stub\|idtok.stub' "$work/log")" 0
check "no JWT in guest answers" "$(for r in fed-aws fed-gcp fed-anthropic fed-openai fed-target; do get "$r"; done | grep -c 'eyJ[A-Za-z0-9_-]*\.eyJ')" 0
kill "$server" 2>/dev/null; server=
