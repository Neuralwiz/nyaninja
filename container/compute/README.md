# Optional CPU graphics runtime (issue #362)

This opt-in image is not bound to production and does not launch a paid container. It provides an unprivileged Xvfb display, Mesa software rendering and FFmpeg capture. It is not a GPU, game engine, remote desktop server or WebRTC endpoint.

Build from repository root:
```sh
docker build -t nyaninja-compute:dev container/compute
docker run --rm --network none --memory 1g --cpus 1 nyaninja-compute:dev sh /usr/local/bin/compute-smoke
```

The smoke checks X11, OpenGL renderer discovery and three captured/encoded frames. It does not prove game performance or mobile streaming.

Next integration: use the existing execution agent authorization and project/artifact identity, provision a separate opt-in container only after resource approval, implement bounded process lifecycle and authenticated media/input adapter. Keep repair containers unchanged. No public VNC port or arbitrary remote command endpoint. Require owner control lease, input release on disconnect, idle shutdown and measured runtime costs. Add actual Godot and browser proof before claiming game support.
