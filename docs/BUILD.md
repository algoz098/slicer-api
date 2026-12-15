# Build System

How the project is compiled: CMake (C++), cmake-js (Node addon), Makefile (Docker).

## Overview of build targets

```
OrcaSlicer/                    (submodule, must be compiled first)
  └── build/                   (libslic3r.a, semver.a, deps)

OrcaSlicerAddon/
  ├── CMakeLists.txt           (addon root: finds OrcaSlicer)
  ├── src/CMakeLists.txt       (defines orcacli_core + orcacli_engine)
  └── bindings/node/CMakeLists.txt (defines orcaslicer_node)

CMake targets:
  orcacli_core    (STATIC lib)  ← AddonCore + utils, links libslic3r
  orcacli_engine  (SHARED lib)  ← EngineAPI.cpp, links orcacli_core
  orcaslicer_node (MODULE .node) ← addon.cc, does NOT link core (dlopen at runtime)
```

## Prerequisites

### Compiled OrcaSlicer

The `OrcaSlicer/` submodule must be compiled **before** the addon:

```bash
cd OrcaSlicer
./build_release_macos.sh    # macOS
# or
./build_linux.sh            # Linux
```

This produces:
- `OrcaSlicer/build/src/libslic3r/liblibslic3r.a`
- `OrcaSlicer/build/src/libslic3r/liblibslic3r_cgal.a`
- `OrcaSlicer/build/lib/libsemver.a`
- Deps in `OrcaSlicer/deps/build/{OrcaSlicer_dep,destdir}/usr/local/`

### System dependencies

- **CMake 3.20+** (for src/CMakeLists.txt)
- **C++17** (GCC 8+, Clang 8+, MSVC 2019+)
- **Node.js 16+** (addon), **24+** (node-api)
- **Boost**, **TBB**, **OpenVDB**, **NLopt**, **CGAL**, **OpenCV**, **OpenCASCADE**
  (all provided by the OrcaSlicer deps build)

## Local addon build (development)

```bash
cd OrcaSlicerAddon/bindings/node
npm ci                    # installs cmake-js, node-api-headers
npm run configure         # cmake configure (via cmake-js)
npm run build             # cmake build
```

### Important CMake options

| Option | Default | Description |
|--------|---------|-------------|
| `ORCASLICER_ROOT_DIR` | `../OrcaSlicer` | Root of the OrcaSlicer submodule |
| `ORCACLI_BUILD_NODE_ADDON` | `OFF` | Builds the N-API binding |
| `ORCACLI_REQUIRE_LIBS` | `OFF` (`ON` in CI) | Fail if libslic3r/semver are not found |
| `ORCACLI_SKIP_CORE_BUILD` | `OFF` | Skip the core build (addon dlopens at runtime) |
| `ORCACLI_BUILD_TESTS` | `OFF` | Compile tests |
| `ORCACLI_ENABLE_ASAN` | `OFF` | AddressSanitizer (debug) |
| `ORCACLI_LIBSLIC3R_ROOT` | `""` | Override for the OrcaSlicer build dir |
| `ORCASLICER_ARCH` | auto | `arm64` or `x64` |

### Architecture detection

CMake detects the OrcaSlicer build dir:
- `OrcaSlicer/build/arm64/` → macOS ARM
- `OrcaSlicer/build/x64/` → x86_64
- Override: `ORCACLI_LIBSLIC3R_ROOT=/path/to/build`

### Memory optimization

`AddonCore.cpp` is compiled with `-O1` (not `-O3`) to avoid OOM on Docker
builders with little RAM. The other files use `-O3`.

### Build output

```
OrcaSlicerAddon/build/
├── src/
│   └── liborcacli_engine.{dylib,so}   ← shared engine
└── bindings/node/
    └── orcaslicer_node.node            ← N-API module
```

The engine is also copied to `bindings/node/build/bindings/node/` to simplify
runtime loading (via `ensure_engine_loaded()`).

## Dependency resolution (src/CMakeLists.txt)

`src/CMakeLists.txt` looks for libs in multiple paths (Linux, Windows, macOS):

```
${ORCASLICER_BUILD_DIR}/deps/usr/local/          ← Linux (destdir)
${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local/   ← Windows
${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/       ← macOS/legacy
${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local/              ← Linux legacy
```

Linked libs (static):
- **libslic3r**, **libslic3r_cgal**, **semver**
- **Boost** (filesystem, log, log_setup, thread, locale, nowide, chrono)
- **TBB**, **TBB malloc**
- **OpenCASCADE** (TKernel, TKBO, TKSTEP, ... ~30 libs)
- **miniz**, **PNG**, **Qhull**, **MPFR**, **GMP**, **JPEG**
- **NLopt**, **admesh**, **freetype**, **clipper**, **clipper2**, **qoi**
- **libnoise**, **glu-libtess**, **mcut**
- System: **expat**, **zlib**, **crypto** (OpenSSL)

> **macOS**: `libcrypto` is looked up in Homebrew (`/opt/homebrew/opt/openssl@3/lib`).
> Requires `brew install openssl@3`.
> Frameworks: **Foundation**, **ModelIO**, **iconv**, **IOKit**, **CoreFoundation**.

> **Linux**: **fontconfig** (via pkg-config), **dl**.

## Docker build (production)

> **Arch naming**: Docker's `TARGETARCH` is `amd64`/`arm64`, but Node.js'
> `process.arch` returns `x64`/`arm64`. The `addon-core` stage stages prebuilds
> under `linux-x64/` (Node convention). The `base` stage normalizes `TARGETARCH`
> before checking prebuilds paths — do not use `TARGETARCH` directly for
> prebuilds lookups.

The `Dockerfile` uses a multi-stage build:

```
deps        → compiles OrcaSlicer dependencies (Ninja)
core        → compiles libslic3r (Ninja, Release, static)
addon-core  → compiles orcacli_engine + orcaslicer_node (cmake-js)
addoncore   → base image with prebuilds (FROM addon-core image)
base        → runtime: Node.js slim + resources + prebuilds
addon-slim  → scratch: prebuilds only (carrier image)
```

### Makefile targets

| Target | Description |
|--------|-------------|
| `make show-meta` | Show OWNER/VERSION/ARCH and image names |
| `make build-all` | Local build of deps + core + addon-core (no push) |
| `make deps-build` | Build the deps stage |
| `make core-build` | Build the core stage |
| `make addon-core-build` | Build the addon-core stage |
| `make addon-base-build` | Build the addon base image |
| `make addon-slim-build` | Build the carrier image (scratch) |
| `make push-all` | Build + push of all images |
| `make push-all-local` | Push already-built local images |
| `make login-ghcr` | docker login ghcr.io (requires GHCR_USER/GHCR_TOKEN) |
| `make linux-build-inside-docker` | Reproduce the CI build locally |

### Makefile variables

| Variable | Default | Description |
|----------|---------|-------------|
| `REGISTRY` | `ghcr.io` | Docker registry |
| `OWNER` | auto (git remote) | Owner/org |
| `VERSION` | auto (`scripts/ci/derive_meta.sh`) | Derived version |
| `ARCH` | auto | `linux/arm64` or `linux/amd64` |
| `PLATFORM` | auto | Docker platform |
| `CI_MAX_JOBS` | `""` | Ninja/CMake parallelism limit |
| `LOW_MEM` | `""` | If `1`, forces `CI_MAX_JOBS=1` |

### Building the slicer-api image

> **Correction 2026-12-15 (measured):** the `slicer-api` **image** is built from
> `node-api/Dockerfile`, **not** from the root `Dockerfile` — but neither file has a
> stage *named* `slicer-api`: the stages of `node-api/Dockerfile` are `addon`, `builder`
> and `runtime` (the last one is the image that ships), and the root `Dockerfile` has
> `deps`, `core`, `node_dist`, `addon-core`, `addoncore`, `base` and `addon-slim`. So
> `--target slicer-api` fails in **both** files with `target stage "slicer-api" could
> not be found`: build **without** `--target`, with `-f node-api/Dockerfile` and the
> repo root as build context:

```bash
# slicer-api image, consuming the prebuilt addon base image
docker buildx build --platform linux/amd64 \
  -f node-api/Dockerfile \
  --build-arg ADDON_BASE=ghcr.io/algoz098/orcaslicer-addon-base:<VERSION>-amd64 \
  -t ghcr.io/algoz098/slicer-api:<VERSION>-amd64 --load .

# Or via Makefile (deps + core + addon + all images)
make build-all
```

### Reproducing the production image on the dockerhost (measured 2026-12-15)

The GitHub CI **skips every stage whose image already exists in the registry**
(`check_image_exists.sh`), so bumping `VERSION_SUFFIX` alone does not rebuild: the CI
would rebuild deps + core from scratch (hours). The fast path on the dockerhost reuses the
base images that are already in the local docker cache:

```bash
git clone --depth 1 https://github.com/algoz098/slicer-api.git slicer-api-git
cd slicer-api-git
printf 'i2' > VERSION_SUFFIX          # new image version: 2.5.2i2

# retag the local base images to the names the Makefile expects (same content, new tag)
docker tag orca-deps:2.5.2i-amd64   ghcr.io/algoz098/orcaslicer-build-deps:2.5.2i2-amd64
docker tag orca-core:2.5.2i-amd64   ghcr.io/algoz098/orcaslicer-core:2.5.2i2-amd64

make addon-core-build addon-base-build addon-slim-build   # ~20-40 min on 8 vCPU
docker buildx build --platform linux/amd64 -f node-api/Dockerfile \
  --build-arg ADDON_BASE=ghcr.io/algoz098/orcaslicer-addon-base:2.5.2i2-amd64 \
  -t ghcr.io/algoz098/slicer-api:2.5.2i2-amd64 --load .

docker push ghcr.io/algoz098/slicer-api:2.5.2i2-amd64
```

Notes:
- `make` derives `VERSION` from `VERSION_SUFFIX` + `OrcaSlicer/version.inc`, so the
  `OrcaSlicer` submodule must be present for `make show-meta`; pass
  `VERSION=... ARCH=amd64 PLATFORM=linux/amd64` explicitly when it is not.
- The `addon-core` stage compiles `AddonCore.cpp` with `-O1`; `CI_MAX_JOBS=4` keeps memory
  in check on a 57 GB / 8 vCPU host.
- **Correction 2026-12-15 (measured):** pushing the images from the dockerhost does **not**
  make the CI skip that stage. `scripts/ci/check_image_exists.sh` runs
  `docker buildx imagetools inspect` and then greps the output for the platform
  (`linux/amd64`). A single-arch image pushed with `docker push` is a plain manifest
  (`application/vnd.docker.distribution.manifest.v2+json`) and its inspect output has no
  platform line, so the check answers `exists=false` and the CI rebuilds the stage anyway.
  Only a **manifest list** (`application/vnd.oci.image.index.v1+json`, with
  `Platform: linux/amd64`) satisfies the check, and that is what the CI itself publishes.
  Practical consequence: a brand-new tag always costs a full CI run (measured: deps 49 min,
  core 22 min, then addon-core, addon-base, addon-slim and slicer-api); the **second** run
  with the same tag skips every stage. The host build is still worth doing: it publishes the
  images early, so the production container can move to the new tag before the CI ends.
- Measured 2026-12-15: the `orcaslicer-build-deps` (9 GB) and `orcaslicer-core` (13 GB)
  images in the `2.5.2i2-amd64` tag were published by the GitHub CI (run `49430837870`),
  not by the host build; the host build published `addon-core`, `addon-base`,
  `addon-slim` and `slicer-api`.

## Build via CI

The scripts in `scripts/ci/` orchestrate the build on GitHub Actions:

- `build_deps_image.sh` — build + push the deps image
- `build_core_image.sh` — build + push the core image
- `derive_meta.sh` — derive VERSION and ARCH
- `check_image_exists.sh` — check whether an image exists in the registry
- `linux_build_inside_docker.sh` — reproduce the build inside a container

## Tests

### Addon tests

```bash
cd OrcaSlicerAddon/bindings/node
npm test    # runs: smoke, unit, options, e2e
```

Files in `test/`: `smoke.js`, `unit.js`, `options.js`, `e2e.js`,
`slice_compare.js`.

### API tests

```bash
cd node-api
npm test    # mocha with tsx, recursive test/
```

### Smoke test

```bash
cd node-api
npm run smoke:slicer    # scripts/smoke-slicer.ts
```

## Build troubleshooting

| Problem | Solution |
|---------|----------|
| `libslic3r not found` | Compile OrcaSlicer first |
| `Boost headers not found` | Check `deps/build/*/include` |
| `OpenSSL libcrypto not found` (macOS) | `brew install openssl@3` |
| OOM when compiling AddonCore.cpp | `CI_MAX_JOBS=1` or `LOW_MEM=1` |
| `.node` loads a stale engine | `ORCACLI_PREFER_LOCAL=1` (default in node-api) |
| `liborcacli_engine.so not found in prebuilds/linux-amd64/` | Docker `TARGETARCH` uses `amd64` but Node.js prebuilds use `x64`. The `base` stage normalizes via `case "$_ARCH" in amd64) _ARCH=x64;; esac`. If you change the prebuilds path convention, update the normalization. |
| `FATAL_ERROR: cmake version` (Windows) | Use CMake 3.13–3.31 |
