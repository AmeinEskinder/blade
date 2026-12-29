echo "# OIDC mint"
fresh tests/apps/oidc --cells 1
account=$(cat "$work/data/oidc/account_id")
check "the account file holds 32 hex digits" "${#account}" 32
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
check "federated fetch stays unserved" "$(get federated | jq -r .error)" "env.AWS.fetch() is declared but OIDC minting is not served yet"
