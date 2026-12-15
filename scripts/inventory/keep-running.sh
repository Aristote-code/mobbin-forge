#!/bin/zsh
# Keeps the catalog run going: restarts it if it exits or dies (sleep, network drop).
cd "$(dirname "$0")/../.."
while true; do
  caffeinate -i npx tsx scripts/inventory/run.ts --model "${MODEL:-haiku}" --concurrency "${CONCURRENCY:-16}" >> output/catalog/nohup.out 2>&1
  echo "$(date -u +%FT%TZ) runner exited ($?), restarting in 60s" >> output/catalog/run.log
  sleep 60
done
