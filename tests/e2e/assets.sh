# Static files, with a Worker and without.
echo "# assets"
python3 tests/assets/run.py "$port" || failed=1
