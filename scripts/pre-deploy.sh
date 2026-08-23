#!/bin/bash
set -e

# CI verification: this exact script is what .github/workflows/ci.yml
# runs on every push to master — confirmed via a real direct push once
# the frontend secrets were correctly scoped as Repository secrets
# (not Environment secrets) on both repos (CI Spec v1.1, Definition of
# Done).
echo "=== SEVO FRONTEND PRE-DEPLOY GATE ==="

echo "[1/2] Syntax check..."
node --check script.js

echo "[2/2] Running Playwright @critical tests..."
npx playwright test --grep @critical --reporter=line

echo ""
echo "=== FRONTEND GATE PASSED ==="
echo "Safe to commit/push to master."
echo "REMINDER: this does NOT auto-deploy to the live site."
echo "The live mirror (D:\\sevo-live-mirror) is a separate, manual, PAT-gated step — run this gate again against the mirrored files before pushing to live/main."
