# One object that takes too much.
echo "# limits"
crash
python3 tests/limits.py ./bin/blade "$port" || failed=1
