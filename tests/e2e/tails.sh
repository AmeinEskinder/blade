echo "# Tail Workers"
fresh tests/services/tails/producer --service tests/services/tails/observer --cells 1
check "a producer can name a tail without a service binding" "$(get receipt)" receipt
for _ in $(seq 100); do grep -q 'observed producer ok' "$work/log" && break; sleep 0.05; done
check "the service received the main Worker's trace" "$(grep -c 'observed producer ok' "$work/log")" 1
fresh tests/services/tails/observer --service tests/services/tails/producer --cells 1
python3 tests/services/tails/test.py "$port" || failed=1
