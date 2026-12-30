ARG NODE_BASE_IMAGE=public.ecr.aws/docker/library/node:22.24.0-bookworm-slim
FROM ${NODE_BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive
ENV npm_config_update_notifier=false
ENV npm_config_fund=false
ENV npm_config_audit=false

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv bubblewrap \
    git git-lfs curl wget ca-certificates jq ripgrep fd-find \
    procps util-linux zip unzip xz-utils build-essential make openssh-client \
    && git lfs install --system \
    && rm -rf /var/lib/apt/lists/*

# Keep the graphics dependency layer separate from the general Linux toolchain.
# Blender's glTF importer needs NumPy. The Blender package recommends it, but
# --no-install-recommends leaves GLB import failing with ModuleNotFoundError.
RUN apt-get update && apt-get install -y --no-install-recommends blender python3-numpy \
    && rm -rf /var/lib/apt/lists/*

RUN blender --background --factory-startup --version

# Isolated Python environment; no GUI or GPU required for physics stepping.
RUN python3 -m venv /opt/mujoco && /opt/mujoco/bin/pip install --no-cache-dir 'mujoco==3.3.5'
COPY mujoco-experiment.py /usr/local/bin/mujoco-experiment.py
RUN /opt/mujoco/bin/python -m py_compile /usr/local/bin/mujoco-experiment.py
COPY mujoco-runtime-smoke.py /usr/local/bin/mujoco-runtime-smoke.py
RUN /opt/mujoco/bin/python /usr/local/bin/mujoco-runtime-smoke.py

COPY engine-export-glb.py /usr/local/bin/engine-export-glb.py
RUN python3 /usr/local/bin/engine-export-glb.py --help

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY cinematic-assemble.py /usr/local/bin/cinematic-assemble.py
RUN python3 -m py_compile /usr/local/bin/cinematic-assemble.py && ffmpeg -version

COPY cinematic-preview.py /usr/local/bin/cinematic-preview.py
RUN python3 -m py_compile /usr/local/bin/cinematic-preview.py

COPY glb-preview.py /usr/local/bin/glb-preview.py
RUN python3 -m py_compile /usr/local/bin/glb-preview.py

COPY creative-cpu-probe.py /usr/local/bin/creative-cpu-probe.py
COPY creative-cpu-postprocess.py /usr/local/bin/creative-cpu-postprocess.py
COPY godot-headless-smoke.py /usr/local/bin/godot-headless-smoke.py
COPY godot-laboratory-verify.py /usr/local/bin/godot-laboratory-verify.py
RUN python3 -m py_compile /usr/local/bin/creative-cpu-probe.py \
    /usr/local/bin/creative-cpu-postprocess.py \
    /usr/local/bin/godot-headless-smoke.py \
    /usr/local/bin/godot-laboratory-verify.py

# Official Godot 4.7-stable editor and matching export templates.
# Headless import/build/export is verified here; a missing binary or template fails the image build.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libfontconfig1 libx11-6 libxcursor1 libxinerama1 libxi6 libxrandr2 libxext6 libxrender1 libgl1 \
    && rm -rf /var/lib/apt/lists/*
COPY godot-install.sh /tmp/godot-install.sh
RUN bash /tmp/godot-install.sh && rm -f /tmp/godot-install.sh \
    && python3 /usr/local/bin/godot-laboratory-verify.py preflight \
    && python3 /usr/local/bin/godot-laboratory-verify.py accept --project /tmp/nyaninja-godot-image-gate
ENV GODOT_EXPORT_TEMPLATES=/opt/godot/export_templates/4.7.stable

RUN mkdir -p /workspace && chmod 0777 /workspace
WORKDIR /workspace
CMD ["sleep", "infinity"]
