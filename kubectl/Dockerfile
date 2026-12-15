FROM alpine:3.25

ENV KUBE_VERSION="v1.32.13"

RUN apk --no-cache add --virtual build curl && \
    curl -Ls -o /usr/local/bin/kubectl https://dl.k8s.io/release/${KUBE_VERSION}/bin/linux/amd64/kubectl && \
    apk del build

RUN apk add --no-cache bash ca-certificates coreutils findutils

RUN chmod +x /usr/local/bin/kubectl

RUN kubectl version --client

ENTRYPOINT ["kubectl"]
