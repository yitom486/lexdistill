#!/usr/bin/env bash
# Exercise the real stack on ephemeral loopback ports, isolated from operator data.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LEXDISTILL_OTLP_PORT=0 LEXDISTILL_PROMETHEUS_PORT=0 LEXDISTILL_GRAFANA_PORT=0
stack=(docker compose -p "lexdistill-ai-smoke-$$-$RANDOM" -f ops/ai-observability/compose.yaml)
cleanup() {
  "${stack[@]}" down --volumes --timeout 10
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${stack[@]}" config --quiet
"${stack[@]}" run --rm --no-deps -v "$PWD/ops/ai-observability:/checks:ro" \
  --entrypoint /bin/promtool prometheus test rules /checks/alerts.test.yaml
"${stack[@]}" up -d --wait --wait-timeout 90
# The published port can reset connections until Grafana finishes starting.
curl --fail --silent --show-error --max-time 4 \
  --retry 30 --retry-all-errors --retry-delay 1 --retry-max-time 35 \
  "http://$("${stack[@]}" port grafana 3000)/api/health"
