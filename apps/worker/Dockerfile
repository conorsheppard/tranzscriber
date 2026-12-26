# syntax=docker/dockerfile:1
# Three independent build stages (whisper.cpp, models, the Java application), then a small runtime image.

# --- whisper.cpp, built from a pinned release tag -------------------------------------------
FROM debian:13-slim AS whisper
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ARG WHISPER_CPP_VERSION=v1.9.6
RUN git clone --depth 1 --branch ${WHISPER_CPP_VERSION} https://github.com/ggml-org/whisper.cpp /src
WORKDIR /src
# GGML_NATIVE=OFF: do not tune for the build machine's CPU, so the image runs on any CPU of
# its architecture. Static libraries make whisper-cli a single file to copy.
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
 && cmake --build build -j"$(nproc)" --target whisper-cli

# --- models, each verified against a pinned SHA-256 -----------------------------------------
FROM debian:13-slim AS models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /models
# Which Whisper models to include. The default image carries base.en; the benchmark image carries both.
ARG MODELS="base.en"
COPY models.sha256 .
RUN set -eu; \
    for m in ${MODELS}; do \
      curl -fsSLo "ggml-${m}.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${m}.bin"; \
      grep " ggml-${m}.bin\$" models.sha256 | sha256sum -c -; \
    done; \
    curl -fsSLo ggml-silero-vad.bin https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin; \
    grep ' ggml-silero-vad.bin$' models.sha256 | sha256sum -c -; \
    rm models.sha256

# --- the Java application ---------------------------------------------------------------------
FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /src
COPY pom.xml .
# Dependencies are fetched in their own layer, so editing code does not download them again.
RUN --mount=type=cache,target=/root/.m2 mvn -B -q dependency:go-offline -DskipTests || true
COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -q package -DskipTests

FROM build AS test
RUN --mount=type=cache,target=/root/.m2 mvn -B test

# --- runtime ----------------------------------------------------------------------------------
FROM eclipse-temurin:25-jre AS runtime
# ffmpeg decodes uploads; libgomp is whisper.cpp's threading runtime.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin worker
COPY --from=whisper /src/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=models /models /models
# An 11-second public-domain clip (from the whisper.cpp repository) for the start-up self-test.
COPY --from=whisper /src/samples/jfk.wav /usr/local/share/tranzscriber/selftest.wav
COPY --from=build /src/target/quarkus-app /app
USER 10001
EXPOSE 8080
# MaxRAMPercentage: the JVM's heap is a small share of the container's memory limit (about
# 300 MB of 2 GiB). Most of the memory is needed outside the heap, by whisper-cli and the
# decoded audio.
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=15 -XX:+ExitOnOutOfMemoryError -Djava.util.logging.manager=org.jboss.logmanager.LogManager"
ENTRYPOINT ["java", "-jar", "/app/quarkus-run.jar"]
