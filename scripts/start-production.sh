#!/bin/sh
set -e

echo "Starting AgroLink production container..."

if command -v freshclam >/dev/null 2>&1; then
  echo "Updating ClamAV signatures..."
  freshclam || echo "WARNING: freshclam failed. Continuing; app startup readiness checks will decide if scanning is usable."
else
  echo "WARNING: freshclam not found."
fi

echo "Checking qpdf..."
qpdf --version || true

echo "Checking clamscan..."
clamscan --version || true

echo "Starting Node app..."
exec node src/server.js