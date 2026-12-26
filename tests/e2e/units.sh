# The packages' own tests.
echo "# units"
check "blood test" "$(BLOOD_NO_VERDICT_CACHE=1 blood test --engine native pkg/codecs pkg/p521 pkg/wire pkg/html pkg/egress pkg/ltx pkg/delta pkg/bucket pkg/fleet pkg/config pkg/storage pkg/cell pkg/front pkg/keeper pkg/handover pkg/blade 2>&1 | grep -o 'failed=.*')" "failed=0 skipped=0 refused=0"
