#!/bin/sh
# Packs only what the site serves into deploy/qvault-site.tar.gz (no contracts, keys or node_modules).
set -eu
cd "$(dirname "$0")/.."
tar czf deploy/qvault-site.tar.gz web/index.html web/sky.svg web/serve.mjs web/shared-ai.mjs web/admin.mjs web/install.sh web/install.ps1 web/docs.html web/favicon.svg web/favicon.ico web/apple-touch-icon.png web/og.jpg web/404.html web/terms.html web/privacy.html web/refunds.html web/tokenomics.html \
  wallet/dist/Qythera.html wallet/dist/try.html wallet/dist/bench.html release/qythera-macos.dmg release/qythera-windows.zip release/qythera-linux.tar.gz release/qythera-agent-windows-x64.exe release/qythera-agent-linux-x64 release/qythera-agent-linux-arm64 release/qythera-agent-macos-arm64 release/qythera-agent-macos-x64 release/SHA256SUMS
tar tzf deploy/qvault-site.tar.gz
