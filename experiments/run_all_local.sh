#!/bin/bash
# Run every experiment with the local model (Ollama, qwen2.5-coder:7b). Resumable.
set -e
cd "$(dirname "$0")/src"
PY=../.venv/bin/python
for E in E4 E1 E3 E2; do $PY run_experiments.py $E; done
$PY e10.py --seeds 0 1 2 3 4 5 6 7 8 9   # E10
