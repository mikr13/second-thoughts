#!/bin/sh
# Run after npm run verify. Ship the built client and Node code only.
set -eu
cd "$(dirname "$0")/.."
test -f dist/client/_shell.html
mkdir -p .data
export COPYFILE_DISABLE=1
tar --format=ustar -czf .data/release.tar.gz \
  package.json src/agent.ts src/box.ts src/demo.ts src/http.ts src/proof.ts src/returns.ts \
  src/purchases.ts src/gmail.ts src/oauth.ts src/ledger.ts src/lifecycle.ts src/manual.ts src/merchants.ts \
  src/reminders.ts src/samples.ts src/tracking.ts fixtures/orders/*.txt scripts/sync.ts \
  fixtures/initial/*.txt fixtures/added/delivery.txt fixtures/prose/delivery.txt fixtures/prose/verified.json \
  scripts/seed.ts scripts/smoke.ts test/*.test.ts test/providers.ts dist/client docs/Animate-UI-LICENSE
du -h .data/release.tar.gz
