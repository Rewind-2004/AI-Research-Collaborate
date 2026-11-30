#!/bin/bash
# Re-run the experiments with Claude. Usage:
#   export ANTHROPIC_API_KEY=sk-ant-...      (never commit this)
#   ./run_claude.sh                  # default model claude-opus-5-5
#   ./run_claude.sh claude-sonnet-5-5
# Optional: CLAUDE_EFFORT=low|medium|high (default low).
set -e
MODEL=${1:-claude-opus-5-5}
: "${ANTHROPIC_API_KEY:?Set ANTHROPIC_API_KEY first}"
cd "$(dirname "$0")/src"
PY=../.venv/bin/python
for E in E4 E1 E3 E2; do $PY run_experiments.py $E --model "$MODEL" --workers 8; done
$PY fix_synthesis.py --model "$MODEL" --workers 8   # E5
$PY e10.py --model "$MODEL" --seeds 0 1 2 3 4 5 6 7 8 9 --workers 8   # E10
