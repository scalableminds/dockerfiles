#!/usr/bin/env bash
set -euo pipefail

IMAGE=scalableminds/alloy

# Syntax check of the bundled config.
docker run --rm --entrypoint /bin/alloy "$IMAGE" fmt /etc/alloy/config.alloy > /dev/null

# Smoke test: the config must load (component arguments are validated at startup).
# Push errors against the dummy endpoint are expected and ignored.
CID=$(docker run -d \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e DOCKER_HOST=unix:///var/run/docker.sock \
  -e LOKI_PUSH_URL=http://127.0.0.1:3100/loki/api/v1/push \
  -e AUTH_USER=test \
  -e AUTH_PASSWORD=test \
  -e INSTANCE_NAME=ci \
  "$IMAGE")
trap 'docker rm -f "$CID" > /dev/null' EXIT

sleep 15
if [ "$(docker inspect -f '{{.State.Running}}' "$CID")" != "true" ]; then
  echo "alloy exited early:"
  docker logs "$CID"
  exit 1
fi
docker logs "$CID" 2>&1 | tail -n 20
echo "alloy config loaded OK"
