#!/usr/bin/env bash
# Registers the current Claude models with their prices (USD per million tokens).
#
#   TOLLGATE_URL=https://tollgate.<you>.workers.dev ADMIN_TOKEN=... scripts/seed-claude-models.sh
#
# Prices were read from https://platform.claude.com/docs/en/about-claude/pricing
# on 2026-12-30. That page lists models by name, not API id, so check the ids
# and prices against it before relying on the budgets. Add other vendors'
# models the same way, with ids like "openai/<model>" or "google/<model>".
set -euo pipefail
: "${TOLLGATE_URL:?set TOLLGATE_URL}" "${ADMIN_TOKEN:?set ADMIN_TOKEN}"

put() {
  curl -fsS -X PUT "$TOLLGATE_URL/admin/models/$1" \
    -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d "$2" >/dev/null
  echo "ok  $1"
}

put anthropic/claude-fable-5-2  '{"input_price":8,"output_price":40,"cache_read_price":0.20,"cache_write_price":10}'
put anthropic/claude-opus-5-6   '{"input_price":4,"output_price":20,"cache_read_price":0.20,"cache_write_price":5}'
put anthropic/claude-sonnet-5-6 '{"input_price":2,"output_price":10,"cache_read_price":0.10,"cache_write_price":2.5}'
# Haiku 5.5 costs 5x once the prompt is over 100,000 tokens.
put anthropic/claude-haiku-5-5  '{"input_price":0.10,"output_price":0.50,"cache_read_price":0.01,"cache_write_price":0.125,"tier_threshold_tokens":100000,"tier_multiplier":5}'
