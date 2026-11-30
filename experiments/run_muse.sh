#!/bin/bash
# Re-run every experiment with Meta's Muse model (settings in .env, never commit it). Resumable.
#   ./run_muse.sh                  # default muse-spark-1.2
set -e
MODEL=${1:-muse-spark-1.2}
cd "$(dirname "$0")/src"
PY=../.venv/bin/python
$PY run_experiments.py E1 --model "$MODEL" --workers 8
$PY fix_synthesis.py --model "$MODEL" --workers 8          # E5 (needs E1)
$PY test_grounded.py --model "$MODEL" --workers 8          # E6 (needs E1)
for E in E4 E3 E7 E2 E8; do $PY run_experiments.py $E --model "$MODEL" --workers 8; done
$PY e10.py --model "$MODEL" --seeds 0 1 2 3 4 5 6 7 8 9 --workers 8   # E10
