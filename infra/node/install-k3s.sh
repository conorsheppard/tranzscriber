#!/bin/sh
# Install single-node K3s the same way on every node: the Lima VM on the Mac today, the
# cloud VM later (from cloud-init). Idempotent: running it again changes nothing.
#
# Environment:
#   K3S_VERSION       required; pinned release, e.g. v1.37.4+k3s1
#   LOCAL_REGISTRY    optional; host:port of a plain-HTTP registry to trust (development only)
#   KUBECONFIG_MODE   optional; default 600
set -eu

: "${K3S_VERSION:?set K3S_VERSION to a pinned release}"

mkdir -p /etc/rancher/k3s

# What is switched off, and why:
#   traefik, servicelb  nothing in this cluster accepts inbound traffic; workers only call out
#   metrics-server      not needed until autoscaling is explored in the lab
# Every component left out is memory and CPU returned to transcription.
cat > /etc/rancher/k3s/config.yaml <<CONFIG
write-kubeconfig-mode: "${KUBECONFIG_MODE:-600}"
disable:
  - traefik
  - servicelb
  - metrics-server
CONFIG

if [ -n "${LOCAL_REGISTRY:-}" ]; then
  cat > /etc/rancher/k3s/registries.yaml <<REG
mirrors:
  "${LOCAL_REGISTRY}":
    endpoint:
      - "http://${LOCAL_REGISTRY}"
REG
fi

if command -v k3s >/dev/null 2>&1 && k3s --version | grep -qF "${K3S_VERSION}"; then
  echo "k3s ${K3S_VERSION} is already installed"
else
  # The installer script is taken from the release tag itself, not from the moving
  # get.k3s.io, so the script and the binary it installs are pinned together.
  # The installer verifies the binary against the release's published SHA-256 sums.
  tag=$(printf '%s' "${K3S_VERSION}" | sed 's/+/%2B/')
  curl -sfL "https://raw.githubusercontent.com/k3s-io/k3s/${tag}/install.sh" -o /tmp/k3s-install.sh
  INSTALL_K3S_VERSION="${K3S_VERSION}" sh /tmp/k3s-install.sh server
  rm -f /tmp/k3s-install.sh
fi

# Wait until the node reports Ready, so callers can apply manifests straight away.
i=0
until k3s kubectl get nodes 2>/dev/null | grep -q " Ready "; do
  i=$((i + 1))
  [ "$i" -gt 60 ] && { echo "node did not become Ready" >&2; exit 1; }
  sleep 3
done
k3s kubectl get nodes
