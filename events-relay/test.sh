#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")"

# Runs the tests inside the freshly built image, so they use its Node
# version and installed dependencies. Tests are mounted, not baked in.
docker run --rm \
  -v "$PWD/test:/app/test:ro" \
  scalableminds/events-relay \
  node --test

# The container must stop promptly on `docker stop` (SIGTERM), not after
# Docker's kill timeout.
container=$(docker run -d scalableminds/events-relay)
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
ready=0
for _ in $(seq 50); do
  logs=$(docker logs "$container" 2>&1)
  if grep -q "Listening on port" <<<"$logs"; then
    ready=1
    break
  fi
  sleep 0.2
done
if [ "$ready" -ne 1 ]; then
  docker logs "$container"
  echo "Container did not start listening"
  exit 1
fi
start=$(date +%s)
docker stop -t 10 "$container" >/dev/null
elapsed=$(($(date +%s) - start))
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$container")
docker logs "$container"
echo "Stopped after ${elapsed}s with exit code ${exit_code}"
[ "$elapsed" -lt 5 ] && [ "$exit_code" -eq 143 ]
