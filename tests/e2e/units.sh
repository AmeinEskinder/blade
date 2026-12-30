# The packages' own tests.
echo "# units"
check "blood test" "$(BLOOD_NO_VERDICT_CACHE=1 blood test --engine native pkg/wire pkg/rewriter pkg/egress pkg/ltx pkg/bucket pkg/fleet pkg/config pkg/storage pkg/cell pkg/front pkg/keeper pkg/handover pkg/blade pkg/worker pkg/oidc 2>&1 | grep -o 'failed=.*')" "failed=0 skipped=0 refused=0"
