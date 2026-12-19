# syntax=docker/dockerfile:1
# The base image is pinned by digest so a rebuild cannot silently pick up a different base.
FROM python:3.13-slim@sha256:608ead88b4be5e5f73e861b3fc7cc07076c9565a907051140a252e4d7be36534 AS base

FROM base AS build
WORKDIR /src
COPY requirements.lock .
# --require-hashes: every package must match a hash recorded in the lock file.
RUN python -m venv /venv && /venv/bin/pip install --no-cache-dir --require-hashes -r requirements.lock
COPY pyproject.toml .
COPY src ./src
RUN /venv/bin/pip install --no-cache-dir --no-deps .

FROM build AS test
RUN /venv/bin/pip install --no-cache-dir pytest
COPY tests ./tests
RUN /venv/bin/python -m pytest -q

FROM base AS runtime
# A fixed numeric user, so Kubernetes can verify runAsNonRoot without reading /etc/passwd.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin worker
COPY --from=build /venv /venv
USER 10001
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["/venv/bin/tzworker"]
