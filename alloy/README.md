# Alloy

Log shipper based on [Grafana Alloy](https://grafana.com/docs/alloy/latest/), the successor of the
end-of-life Promtail. Drop-in replacement for `scalableminds/promtail`: same environment variables,
same labels (`container`, `instance`).

## Usage

Run using docker:

```sh
docker run -v /var/run/docker.sock:/var/run/docker.sock \
    -v alloy-data:/var/lib/alloy/data \
    -e LOKI_PUSH_URL="<domain>/loki/api/v1/push" \
    -e AUTH_USER="<user>" \
    -e AUTH_PASSWORD="<password>" \
    -e DOCKER_HOST="unix:///var/run/docker.sock" \
    -e INSTANCE_NAME="HelloWorld" \
    scalableminds/alloy
```

This will scrape all containers with label `gather.logs=true`.

## Configuration

Environment Variables:

| Name | Description |
|------|-------------|
| `LOKI_PUSH_URL` | URL to push to (e.g. `<domain>/loki/api/v1/push`) |
| `AUTH_USER` | User for Basic Auth |
| `AUTH_PASSWORD` | Password for Basic Auth |
| `DOCKER_HOST` | Docker host (e.g. `unix:///var/run/docker.sock`) |
| `INSTANCE_NAME` | Name of the instance |

## Differences to `scalableminds/promtail`

- **Positions / state** are stored under `/var/lib/alloy/data` (promtail: `/var/log/positions.yaml`).
  Mount a volume there so that restarts don't re-read logs. Positions are not migrated from promtail.
- **HTTP server**: promtail had its server disabled. Alloy always runs one on `127.0.0.1:12345`
  (debug UI, `/metrics`, `/-/ready`). It is bound to localhost inside the container, so nothing is
  exposed. To scrape metrics, override the command with `--server.http.listen-addr=0.0.0.0:12345`.
- Anonymous usage reporting is disabled (`--disable-reporting`).
