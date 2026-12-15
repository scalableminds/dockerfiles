#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")"

# Runs the tests inside the freshly built image, so they use its Node
# version and installed dependencies. Tests are mounted, not baked in.
docker run --rm \
  -v "$PWD/test:/app/test:ro" \
  scalableminds/events-relay \
  node --test
