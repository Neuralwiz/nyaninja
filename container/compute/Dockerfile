FROM public.ecr.aws/docker/library/debian:bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb xauth x11-utils mesa-utils libgl1-mesa-dri ffmpeg python3 tini ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 compute \
    && mkdir -p /workspace && chown compute:compute /workspace
USER compute
WORKDIR /workspace
ENV LIBGL_ALWAYS_SOFTWARE=1
COPY --chown=compute:compute smoke.sh /usr/local/bin/compute-smoke
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["sleep","infinity"]
