echo "# RPC promise pipelining"
fresh tests/apps/rpc --max-subrequests 1
check "two separate calls exceed the budget" "$(get two-calls)" '"Too many subrequests."'
check "one request for an object chain" "$(get object-chain)" 15
check "one request for an entrypoint chain" "$(get service-chain)" 3
check "same-object target stays local" "$(get local-target)" true
check "one request for a property argument" "$(get local-property)" '"answer=7"'
check "one request for a call argument" "$(get local-call)" '"answer=4"'

fresh tests/apps/rpc --max-subrequests 2
check "one request to open a session and one for the entire capability chain" "$(get cap-chain)" 7

fresh tests/services/main --service tests/services/auth --cells 2 --max-subrequests 1
check "one request for a separate Worker and its returned target" "$(get pipeline)" '"admin"'
check "one request for two calls on the same service" "$(get sibling)" '"valid:alice:s3cr3t"'
