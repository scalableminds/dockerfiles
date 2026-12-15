ARG GO_VERSION=1.22
ARG SLURM_VERSION=25.05.9
ARG DEBIAN_VERSION=debian13

FROM cimg/go:$GO_VERSION AS builder

ARG SLURM_EXPORTER_VERSION=0.21.2

WORKDIR /build
RUN wget "https://github.com/scalableminds/prometheus-slurm-exporter/archive/refs/tags/${SLURM_EXPORTER_VERSION}.zip" && unzip "${SLURM_EXPORTER_VERSION}.zip"
RUN go build -C "prometheus-slurm-exporter-${SLURM_EXPORTER_VERSION}" -o /build/bin/prometheus-slurm-exporter

FROM scalableminds/slurmctl:$SLURM_VERSION-$DEBIAN_VERSION

COPY --from=builder /build/bin/prometheus-slurm-exporter  /usr/bin

ENTRYPOINT [ "/usr/bin/prometheus-slurm-exporter" ]
