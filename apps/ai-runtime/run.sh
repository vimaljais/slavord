#!/usr/bin/env bash
set -euo pipefail

export HSA_ENABLE_DXG_DETECTION="${HSA_ENABLE_DXG_DETECTION:-1}"
export PYTHONUNBUFFERED=1

cd "$(dirname "$0")"
exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "${AI_RUNTIME_PORT:-8100}"