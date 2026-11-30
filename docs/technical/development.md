# Development

This document captures maintainer-facing repository structure and verification expectations.

For architecture rules, see [Architecture Design Principles](architecture-principles.md).

## Path And State Ownership Rules

Use the domain path runtime for each path semantic: filesystem paths use Node/Electron path APIs, project and Knowledge paths use their dedicated relative-path runtimes, remote SFTP paths use POSIX normalization, and provider URL paths use `src/shared/modelProviderEndpoint.ts`. Do not add a second normalizer for an existing semantic.

Renderer state that participates in a cross-module workflow must be changed through its owner action. In particular, Kubernetes modal state is updated through `workspace.updateK8sUiState`; components and modal renderers should not assign the store fields directly. The state ownership audit protects these fields and should be extended when a new shared workflow state is introduced.

## Repository Structure

- `src/main`: Electron main-process bootstrap, runtime composition, IPC registration, and backend integrations.
- `src/main/backend`: main-process domain runtimes for persistence, OS access, subprocesses, sockets, credentials, SSH, database, Kubernetes, Codex, and app services.
- `src/main/ipc`: IPC channel registration by domain.
- `src/preload`: secure preload bridge construction.
- `src/shared`: process-neutral contracts, DTOs, shared rules, and selected Node-only shared runtimes consumed by main/tests.
- `src/renderer/src/components`: Vue presentation and container components.
- `src/renderer/src/services`: renderer clients, guards, controllers, and pure runtime helpers grouped by domain subdirectory.
- `src/renderer/src/stores`: Pinia store composition and shell/domain state factories.
- `resources`: packaged icons and helper scripts.
- `scripts`: build, packaging, audit, and smoke-test automation.
- `tests`: Vitest and Playwright-oriented test coverage.

## Main Backend Directories

Main-process backend files are grouped by product or platform domain under `src/main/backend/`.

Use these directories for new backend files:

- `agent`
- `ai`
- `app`
- `assets`
- `chat`
- `codex`
- `control`
- `database`
- `extensions`
- `imGateway` (see [IM Gateway](im-gateway.md))
- `files`
- `knowledge`
- `kubernetes`
- `mcp`
- `quick-commands`
- `settings`
- `ssh`
- `terminal`
- `user`

Keep backend domain facades stable when they protect IPC, runtime composition, or tests from churn. Add root-level `src/main/backend/*.ts` files only for deliberate cross-domain compatibility or composition points.

## Renderer Service Directories

Renderer service files are grouped by product domain under `src/renderer/src/services/`.

Use these directories for new service files:

- `ai`
- `app`
- `assets`
- `common`
- `database`
- `extensions`
- `imGateway` (see [IM Gateway](im-gateway.md))
- `files`
- `knowledge`
- `kubernetes`
- `quick-commands`
- `settings`
- `terminal`
- `user`
- `workspace`

Avoid adding new root-level service files unless the file is intentionally a cross-domain compatibility facade. Prefer preserving public method names while moving implementation into the owning domain directory.

## Verification

### Product Telemetry Default

Product telemetry is enabled by default and does not block first launch with a consent dialog. The Privacy settings page remains the opt-out control. Only anonymous installation and daily-active signals are sent; terminal content, commands, paths, host names, accounts, and logs are excluded. The consent dialog implementation remains in the main process so the policy can be changed without redesigning the runtime.

### Release Runtime Environment

Terminal color variables use app defaults. A packaged launch gets `TERM=xterm-256color` when no terminal type is configured, truecolor, and `CLICOLOR=1`; the app removes inherited `NO_COLOR` because it is a launcher/debug opt-out that would otherwise make the published terminal appear uncolored. Configured terminal type and color settings remain respected. Build-tool mirror variables affect packaging only and are not runtime configuration.

For structural TypeScript or import-path changes, run:

```bash
npm run typecheck
```

For renderer UI text changes, run:

```bash
npm run audit:i18n
```

This checks that tracked renderer UI text is covered by explicit i18n keys or the static legacy text catalog.

For store ownership, panel lifecycle, or main/shared registry changes, run:

```bash
npm run audit:state-ownership
```

The audit rejects direct writes to protected workspace fields, direct `v-model` bindings to those fields, `activePanelId` writes outside its navigation owner, and exported mutable bindings or containers in main/shared code. It runs automatically before `npm test` and `npm run build`.

For plugin manifest, runtime, contribution, or packaging changes, run:

```bash
npm run typecheck
npx vitest run tests/extensions-backend.test.ts tests/extensions-client.test.ts
npm run audit:i18n
npm run audit:package-config
npm run audit:client-mocks
```

Built-in plugin manifests live under `resources/builtin-plugins`. External plugin package development is documented in the [Developer Integration Guides](../developer/index.md), and runtime trust boundaries are documented in [Plugin Runtime](plugin-runtime.md).

For runtime or user-visible behavior changes, add focused tests at the changed boundary and run the relevant test command. Full end-to-end verification remains the release-level regression gate:

```bash
npm run test:e2e
```

## Built-In Guide Maintenance

The product guide shipped into the Knowledge Base lives under `docs/usage/best-practices/`. Keep the `zh-CN` and `en-US` trees aligned at 17 numbered articles. Every detailed article starts with `从哪里打开` / `Where To Open It` and names the actual rail icon, button, menu, shortcut, or settings page that reveals the feature before explaining the resulting surface. Screenshots are locale-specific: Chinese articles use `images/zh-CN/`, English articles use `images/en-US/`, and the capture pipeline must run once in each application language.

Capture screenshots from the real seeded application and generate numbered callouts with:

```bash
npm run build
node scripts/docs-screenshots/capture.js --locale zh-CN
node scripts/docs-screenshots/capture.js --locale en-US
python3 scripts/docs-screenshots/annotate.py
```

Run the guide audit after editing prose, links, filenames, or images:

```bash
npm run audit:best-practices-docs
```

The audit verifies the bilingual article set, entry-path sections, screenshots, index membership, and every bundled local link. It runs automatically before `npm test` and `npm run build`. Bundled guide updates use a SHA-256 manifest: unchanged product files update with the app, user-edited files remain untouched, and retired unmodified files are removed.

## Local JumpServer Integration Lab

The current development workstation has an isolated JumpServer v4.10.17 lab for
testing the real asset refresh integration. The VM disk and JumpServer data are
stored on the internal Samsung SSD at:

```text
/media/tester/0e309940-ef14-4090-84c0-346ff5b89a2d/jumpserver-lab
```

Do not move this lab to `/media/tester/sdd`; that mount is a slower removable
disk. The lab runs in a 4 vCPU, 8 GiB QEMU/KVM virtual machine so it does not
consume the host Docker data directory. Its host ports are bound to loopback
only:

- Web and API: `http://127.0.0.1:8080`
- JumpServer SSH gateway: `127.0.0.1:2222`
- VM maintenance SSH: `127.0.0.1:10022`

Use the lab controller to manage and inspect it:

```bash
/media/tester/0e309940-ef14-4090-84c0-346ff5b89a2d/jumpserver-lab/labctl.sh start
/media/tester/0e309940-ef14-4090-84c0-346ff5b89a2d/jumpserver-lab/labctl.sh status
/media/tester/0e309940-ef14-4090-84c0-346ff5b89a2d/jumpserver-lab/labctl.sh stop
```

The controller status check expects HTTP 200 from the Web entry point and HTTP
401 from the asset API when no token is supplied. This proves that the service
and authentication boundary are available, but it does not prove an authorized
asset synchronization.

Run the opt-in live backend test with a disposable administrator Private Token:

```bash
AIOPSTERM_LIVE_JUMPSERVER_URL=http://127.0.0.1:8080 \
AIOPSTERM_LIVE_JUMPSERVER_TOKEN='<private-token>' \
npm run test:live:jumpserver
```

The test uses the actual JumpServer and aiopsterm SQLite backends. It creates a
uniquely named Linux host in JumpServer, refreshes it into an isolated temporary
aiopsterm database, renames it remotely and verifies an in-place update, deletes
it remotely and verifies stale-record removal, then removes all temporary local
state. JumpServer calls the credential a Private Token, but its HTTP
authentication scheme is `Authorization: Token <private-token>`.

For an end-to-end refresh test:

1. Open `http://127.0.0.1:8080`, sign in with the initial administrator
   account, and replace the default password.
2. Create a JumpServer Private Token for the test administrator.
3. Create one Linux host asset with a unique name, address, platform, and node.
4. In aiopsterm, configure the JumpServer API URL as
   `http://127.0.0.1:8080` and save the Private Token.
5. Run Refresh JumpServer Resources and confirm that the host appears once with
   its JumpServer asset id, address, platform, and node path.
6. Rename the host in JumpServer, refresh again, and confirm the existing local
   record is updated instead of duplicated.
7. Disable or delete the host in JumpServer, refresh again, and confirm the
   product's documented stale-resource behavior.

The VM currently enables only the components needed for asset API testing:
Core, Celery, Web, PostgreSQL, and Redis. Koko, Lion, and Chen are disabled, so
interactive protocol-gateway testing requires a separate lab configuration.
`labctl.sh` and the VM files are workstation-local artifacts and are not part of
the application package.

## Cline Agent Sidecar Verification

Electron 31 cannot load the Node 22-oriented Cline SDK directly. Classic host management and DB AI therefore use an independent bundle executed by the exact-pinned Node `22.20.0` runtime. Bun `1.3.13` is only the bundler and is not distributed. After changing Agent contracts, profiles, provider mapping, tool bridges, persistence, approvals, abort handling, or packaging, run:

```bash
npm run typecheck
npm run test -- tests/cline-agent-runtime.test.ts tests/cline-agent-sidecar-runtime.test.ts tests/cline-agent-sidecar-supervisor.test.ts tests/cline-agent-profiles.test.ts tests/classic-cline-ai-chat-runtime.test.ts tests/ai-chat-action-runtime.test.ts tests/ai-panel-history-runtime.test.ts tests/codex-terminal-bridge.test.ts tests/database-backend.test.ts
npm run build:cline-sidecar
npm run audit:cline-sidecar
npm run audit:package-config
```

The sidecar audit launches the actual current-platform Node runtime and bundle, validates the versioned ready/ping/graceful-shutdown/zero-exit sequence, and creates/stops sessions for every supported provider mapping without network calls. A deterministic proxied SSE scenario also proves `model -> approval -> tool -> result -> model -> final`. The audit verifies bundle hashes, the metafile dependency boundary, the complete CycloneDX component inventory, third-party notices, Node's upstream license file, and the absence of Claude Agent SDK and SAP SDK implementation code. The ignored output directory must be rebuilt on each target OS. Release verification must additionally prove that packaged resources contain the runtime, bundle, manifest, metafile, SBOM, notices, Node license, Cline license, and attribution while `app.asar` excludes `@cline/*`, sidecar source, and all reference-only source trees. macOS and Windows validation must run on native signing/package runners; Linux output does not prove those platform artifacts.

Package and release work should also use the package audits documented in the usage package verification guide.

### Native Module ABI During Tests

Vitest runs in jsdom but may be launched by a newer workstation Node than the supported package-build toolchain. Node 25 exposes an incomplete global `localStorage` when no storage file is configured, and its native `fetch` rejects jsdom `AbortSignal` instances. `tests/setup.ts` therefore installs a deterministic in-memory Storage and bridges only fetch-bound abort signals to Node's native implementation. Keep jsdom's own Abort types for DOM `addEventListener({ signal })`; replacing them globally breaks renderer tests.

`better-sqlite3` and `node-pty` are native Node addons. Electron 31 uses module ABI 125, while the repository's Node 22 test runtime uses ABI 127. A single `better_sqlite3.node` cannot serve both processes. A development installation therefore keeps two physical SQLite bindings below `better-sqlite3/lib/binding/node-v<abi>-<platform>-<arch>/`. This is still one npm package, one application database, and one business implementation; only the approximately 2 MiB ABI-specific machine-code binding is duplicated. The existing `bindings` loader selects the matching file from `process.versions.modules`, so Vitest and Electron do not overwrite each other's SQLite binary.

`npm test` prepares and verifies only the Node/Vitest binding. This path does not resolve, launch, rebuild, or otherwise require the Electron runtime, so Node-only CI can run with just its own installed binding. To prepare or verify it explicitly:

```bash
npm run native:ensure:node
npm run native:ensure:node -- --check
```

`npm run dev`, `npm start`, `npm run build:start`, and both source E2E commands prepare the Node and Electron SQLite bindings, then verify both runtimes. Package builds force-refresh the Electron binding before packaging. To prepare or verify Electron explicitly:

```bash
npm run native:ensure:electron
npm run native:ensure:electron -- --check
```

The explicit recovery commands remain `npm run rebuild:native:node` and `npm run rebuild:native:electron`; `npm run rebuild:native` stays as the Electron-refresh alias used by package jobs. Node rebuilds discard inherited Electron/cross-build npm variables. Preparation is serialized with a token-owned workspace lock: a dead PID is recovered immediately, a live owner is never evicted merely because a build is long, malformed lock data must be explicitly stale, and a process removes only its own lock. The versioned manifest supports a Node-only record and preserves another runtime record only when its path and SHA-256 remain valid.

The guard removes and rejects every `bindings@1.5.0` candidate that precedes `lib/binding`, including `build`, `Debug`, `Release`, `out`, `compiled`, and `addon-build` variants. It probes `better-sqlite3` with an in-memory query and verifies `node-pty` in each runtime included by the command, so an ABI mismatch fails before application or test startup. On Windows, stop every process using the target runtime before a forced rebuild or package rebuild; Windows does not allow a loaded `.node` file to be replaced, and the helper preserves the old destination when replacement cannot begin safely.

The development tree needs both SQLite ABI bindings, but an application package does not. The `afterPack` hook validates the manifest and Electron binding hash, deletes the Node binding and all shadow candidates, and writes an Electron-only manifest. `audit:packaged-app` requires that sole binding and uses the packaged Electron executable with `ELECTRON_RUN_AS_NODE=1` to run a real in-memory `SELECT 1`. Treat any guard or packaged probe failure as an environment/build failure, not as a passing product verification.

For background preset changes, regenerate the deterministic WebP assets and review previews:

```bash
node scripts/generate-backgrounds.mjs --preview-dir test-results/background-previews
```

This script writes `src/renderer/src/assets/backgrounds/<id>.webp`. Keep `src/renderer/src/config/settings.ts` in sync with the generated preset ids.

## Terminal Performance Verification

### Crash And Renderer Diagnostics

Installed-user troubleshooting belongs in the best-practices guide. Maintainers can enable deeper local diagnostics with `AIOPSTERM_CRASH_DIAGNOSTICS=1`; `npm run build:start` enables it for the development launch. Crash dumps remain local under `<userData>/crashes/`. Inspect `electron.render-process-gone`, `electron.child-process-gone`, `process.uncaught-exception`, and `crash-diagnostics.ready` in the runtime log.

After an abnormal exit, the next launch uses one-shot crash safe mode: threaded terminal rendering is disabled, worker 2D is forced, and hardware acceleration is disabled until a clean exit. Set `AIOPSTERM_CRASH_SAFE_MODE=0` only for a controlled comparison. To isolate threaded rendering, use `AIOPSTERM_THREADED_TERMINAL=0`. To inspect the terminal GPU backend, run:

```bash
npm run build
npm run probe:terminal-gpu
```

These flags and probes are maintainer diagnostics and must not be added to the packaged-user troubleshooting guide.

The tracked `test-data/terminal-100000-lines.txt` and `test-data/single-long-line.txt` files are synthetic UTF-8 terminal fixtures for manual large-output and long-line checks. They contain generated host names and paths rather than production data; automated tests do not load them by default.

Terminal renderer throughput changes must be validated with the threaded stress harness before claiming performance success. Use the short gates while iterating:

```bash
AIOPSTERM_TERMINAL_STRESS=1 VITE_AIOPSTERM_TERMINAL_STRESS=1 AIOPSTERM_TERMINAL_STRESS_PROFILE=mixed-switch AIOPSTERM_TERMINAL_STRESS_DURATION_MS=10000 AIOPSTERM_TERMINAL_STRESS_SWITCH_INTERVAL_MS=5000 npm run test:e2e -- tests/e2e/terminal-stress.spec.ts --reporter=list
AIOPSTERM_TERMINAL_STRESS=1 VITE_AIOPSTERM_TERMINAL_STRESS=1 AIOPSTERM_TERMINAL_STRESS_PROFILE=mixed-switch AIOPSTERM_TERMINAL_STRESS_DURATION_MS=60000 AIOPSTERM_TERMINAL_STRESS_SWITCH_INTERVAL_MS=5000 npm run test:e2e -- tests/e2e/terminal-stress.spec.ts --reporter=list
```

The release-level stress profile is 20 minutes:

```bash
AIOPSTERM_TERMINAL_STRESS=1 VITE_AIOPSTERM_TERMINAL_STRESS=1 AIOPSTERM_TERMINAL_STRESS_PROFILE=mixed-switch AIOPSTERM_TERMINAL_STRESS_DURATION_MS=1200000 AIOPSTERM_TERMINAL_STRESS_SWITCH_INTERVAL_MS=5000 npm run test:e2e -- tests/e2e/terminal-stress.spec.ts --reporter=list
```

Check frame percentiles, paint latency, foreground/background switch latency, foreground/background write counters, real PTY echo latency, CDP live heap delta, canvas count, queue backlog, and worker error counts in the `[terminal-stress]` JSON line. The release default is threaded core plus worker 2D RenderGroup painting; WebGL validation must explicitly set `AIOPSTERM_TERMINAL_RENDER_BACKEND=webgl2` and should be treated as an experimental acceleration gate until switch and paint tail latency match the 2D backend. Heap sampling and heap snapshot artifacts are written to `test-results/terminal-stress/`; the JSON also includes allocation hotspots and a post-GC object summary for retained-object inspection. `performance.memory` fields are useful diagnostics, while retained-object assertions use CDP `Runtime.getHeapUsage` and heap snapshot object sizes. Do not treat a 10-second smoke pass as evidence for the 20-minute target.

The stress memory report separates live-state and teardown evidence. The live-state samples run after the write/switch workload, regression probes, and two GC runs while stress terminal panels and threaded hosts still exist; this verifies that long-running output, queues, cached snapshots, and visible surfaces do not grow unexpectedly under load. The `teardown` section then closes the stress terminal UI panels without killing reusable PTY sessions, waits for threaded hosts/canvases to detach, runs GC twice again, and reports host/canvas/heap deltas against the pre-stress baseline. The CDP heap snapshot is taken after this teardown phase, so retained-object inspection represents the close-all-UI state.

The foreground/background switch latency gate is deliberately looser than normal foreground paint and echo latency. The switch path includes DOM split-layout replacement, threaded host surface reattachment, fit/resize, and the first repaint of the newly visible pane; users can tolerate this being slower than normal keystroke echo. The stress gate still requires the switched pane to become paintable and repaint within 500 ms p95, and treats missing surface attachment or missing repaint as a functional regression.

The same result includes `regressions` probes for content freshness, foreground/background switching, ANSI same-text repaint, scrollback/scrollbar behavior, soft-wrapped selection copying, and keyboard/IME focus. Any failed probe should be treated as a functional terminal regression even when frame metrics look healthy.

For detailed desktop terminal diagnostics, enable Settings > Terminal > Enable debug logs. The startup environment flag `AIOPSTERM_TERMINAL_DEBUG_LOGS=1` alone is insufficient: settings hydration replaces it with `terminal.debugLogs`, and debug file writes also require that saved setting. See [Runtime Diagnostics](terminal-renderer-architecture.md#runtime-diagnostics) for activation and startup capture. Disable debug logging after diagnosis so it does not become the stress-test bottleneck.

## Platform Iteration

Cross-platform work should stay iterative: make one narrow platform change, add focused tests or audits for that boundary, then commit locally. Do not push from the implementation loop unless a separate release or collaboration step asks for it.

Keep compatibility layers thin and prefer Electron or Node runtime facilities over app-wide branching. Current platform seams are:

- `src/main/backend/app/platformRuntime.ts` for local shell defaults, executable suffix lookup, and transient socket/named-pipe paths.
- `src/main/backend/app/nativeNotificationRuntime.ts` for Electron native desktop notifications behind a testable adapter.
- `src/renderer/src/services/files/filesRuntime.ts` for file-browser path style. Local Windows sessions use Windows paths; remote and SFTP sessions keep POSIX paths.
- Existing Electron preload IPC for platform discovery, such as `window.aiops.platform()`, instead of renderer-side OS probing.

Package scripts are platform entry points, not proof of support:

```bash
npm run build:linux:appimage
npm run build:linux
npm run build:deb
npm run build:linux:one-click
npm run build:mac
npm run build:mac:dir
npm run build:mac:one-click -- --china-mirror
npm run build:mac:one-click -- --china-mirror --release
npm run build:win
npm run build:win:dir
```

Source is published through the Git repositories rather than npm or a generated source archive. The desktop application uses the `master` branch of `https://github.com/TangGee/aiopsterm`, and the embedded Codex source keeps its complete history on the `main` branch of `https://github.com/TangGee/aiopsterm-codex`.

`codex-source.json` records the exact Codex commit used by the application. Run `npm run codex:ensure-source` before development or packaging; it validates an existing `codex/` checkout without overwriting it, and clones the locked commit only when the directory is absent. Codex changes keep their own history and use `codex:` commit messages; after pushing a Codex commit, update the lock file in the main repository.

Use the target wrappers when validating the four installable package outputs independently:

```bash
npm run package:build -- linux-appimage
npm run package:build -- linux-deb
npm run package:build -- macos
npm run package:build -- windows
npm run package:verify -- linux-appimage
npm run package:verify -- linux-deb
npm run package:verify -- macos
npm run package:verify -- windows
```

`package:build:matrix` builds the targets that belong to the current host platform by default. Each wrapper refuses to run a target on the wrong OS and clears that target's previous artifact/unpacked output before building, so Linux development can prove the Linux AppImage/deb scripts but cannot be used as evidence for macOS or Windows packages.

The Linux one-click wrapper (`npm run build:linux:one-click`) is the maintainer entrypoint for a complete native Linux package pass. Linux release artifacts are built on the Ubuntu 20.04/glibc 2.31 baseline; packaged-app verification inspects Electron, sidecar, shared-library, and native-addon ELF requirements and rejects a newer glibc dependency. The wrapper checks or installs missing toolchain commands with the host package manager, runs `npm ci` by default, builds AppImage and deb packages, and verifies both targets. `scripts/build-linux.sh` supports `--skip-setup`, `--skip-dependencies`, `--run-tests`, `--run-e2e`, `--china-mirror`, `--npm-registry <URL>`, `--appimage-only`, `--deb-only`, and `--setup-only`; mirror variables are scoped to child processes and low-memory hosts default Cargo to two build jobs. An explicit npm registry takes precedence over both the default registry and the npm registry selected by `--china-mirror` without changing the Electron or Rust mirror selection. China-mirror mode uses Gitee and npmmirror for the NVM/Node bootstrap, npmmirror for npm and Electron binaries, rsproxy for the rustup bootstrap, Rust, and Cargo, and a GitHub proxy for release/git inputs; Electron headers stay on the dedicated Electron CDN because npmmirror does not carry the archives consumed by `node-gyp`. AppImage packaging uses electron-builder's static `1.0.3` toolset with zstd compression, so the launcher does not require `libfuse.so.2`; the package audit rejects a launcher with a remaining FUSE 2 dependency.

The macOS one-click wrapper (`npm run build:mac:one-click`) performs the equivalent native macOS package pass. It checks Xcode Command Line Tools and the standard packaging commands, installs a pinned Node.js LTS toolchain in the user cache when the active Node release is unsupported, installs missing Python through Homebrew and rustup through the selected endpoint, runs `npm ci`, builds the dmg and zip through `package:build -- macos`, and finishes with `package:verify -- macos`. `scripts/build-macos.sh` supports `--skip-setup`, `--skip-dependencies`, `--run-tests`, `--run-e2e`, `--setup-only`, `--china-mirror`, `--npm-registry <URL>`, and `--codex-package-dir <DIR>` for the existing complete-package cache override. After dependency installation, the wrapper restores an incomplete build-time `Electron.app` when needed, removes its download quarantine, applies a local ad-hoc signature, and performs a launch probe before any native ABI rebuild. This prevents macOS from moving the temporary build runtime to Trash; release signing of the packaged application remains a separate later step. The China option uses process-local npmmirror, rsproxy, Tsinghua Homebrew settings, and the checksum-verified Codex V8 GitHub mirror prefetcher without changing persistent user configuration; if every GitHub mirror is unavailable, the source builder retains its normal direct-download fallback. Electron runtime headers remain on the official artifacts endpoint because npmmirror's Electron release checksum list does not include the mirrored header archive required by node-gyp verification. The default daily-build mode explicitly disables Developer ID discovery and Apple credentials, applies a local ad-hoc signature, and skips notarization even when release credentials exist on the machine. Pass `--release` only for distributable packages; it requires Developer ID signing and notarization and validates the stapled ticket and Gatekeeper result. Set `AIOPSTERM_MAC_ADHOC_SIGN=0` to disable the ad-hoc fallback outside the wrapper. Native runtime manifests use ordinary SHA-256 on Windows and Linux. For 64-bit macOS Mach-O files they hash executable content after removing the `LC_CODE_SIGNATURE` payload and normalizing signature-dependent `__LINKEDIT` sizes, so the same binary remains verifiable after Developer ID signing while any executable-content change still fails the audit.

The shared packaged-app smoke test also opens General Settings in the installed renderer, reads the localized help page from the packaged `Resources/docs` tree, decodes a bundled background preset, and requires its computed preview style to remain centered with `background-size: cover`. This check runs through `package:verify` on every native target and prints the repository revision used for the verification run, so a platform-specific package cannot silently ship missing documentation or incorrectly scaled background assets.

Renderer navigation keeps two independent state axes. `activeModule` owns the left-hand source context, while `activeCenterSurface` owns the central surface. Terminals, knowledge documents, project files, quick commands, and AI-created work panels all use `main-workspace` without rewriting `activeModule`; module rail actions select both the source and that module's default central surface. Assets is the deliberate exception: it is a full central workspace and never a narrow left panel, while starting an asset SSH connection immediately selects Workspace on both axes regardless of the eventual connection result. Global panel navigation may reveal `main-workspace`, but ordinary tab activation is layout-neutral. Control session snapshots persist both fields and intentionally reject snapshots that predate this state model.

`build:codex` is a Node dispatcher. Linux and macOS continue through the shell-based Codex package builder. Windows stays in the Node entrypoint and invokes Codex's Python package builder against the Windows MSVC target, so the default Windows flow builds `codex.exe`, `rg.exe`, `codex-command-runner.exe`, and `codex-windows-sandbox-setup.exe` from the local `codex/` source package inputs. `AIOPSTERM_CODEX_PACKAGE_DIR` and `AIOPSTERM_CODEX_BIN` remain cache/custom-package overrides; individual Windows helper overrides are `AIOPSTERM_CODEX_RG_BIN`, `AIOPSTERM_CODEX_COMMAND_RUNNER_BIN`, and `AIOPSTERM_CODEX_WINDOWS_SANDBOX_SETUP_BIN`.

The repository does not require a remote Git host or hosted CI service for release verification. Native Windows verification can be run through `scripts/build-windows.ps1` (or its `.cmd` wrapper), Linux through `scripts/build-linux.sh`, and macOS through `scripts/build-macos.sh`. These wrappers apply download-source overrides only to their child processes and leave repository, user, and machine configuration unchanged.

For package-facing changes, run at least:

```bash
npm run audit:package-config
npm run typecheck
```

After a package build on the target platform, run:

```bash
npm run test:e2e:packaged
```

The packaged E2E launches the unpacked packaged app with an isolated user-data directory, checks the main window, local terminal surface, Files module entry point, and verifies packaged control notifications through the platform control socket or Windows named pipe.

## Current Local Linux Test Package

Version `0.1.5` is the current release candidate. Its changes, limitations, and required acceptance are maintained in [0.1.5 Release Notes](../usage/release-0.1.5.md). It has not been published; the verified stable release below remains `0.1.4` until the new release passes its own gates.

Version `0.1.4` was [published on 2026-11-19](https://github.com/TangGee/aiopsterm/releases/tag/v0.1.4), built from clean revision `2003b6cfb7b79f58c1fbc17b58453599b14f9ef2`. [Installer workflow 44284862734](https://github.com/TangGee/aiopsterm/actions/runs/44284862734) passed on Linux, Windows and macOS. User-visible changes and release limits are maintained in [0.1.4 Release Notes](../usage/release-0.1.4.md). All 13 GitHub assets match their local SHA-256 digests. All five installers and the two release checksum/provenance records on the China mirror passed full-object hash and CDN response checks.

- Delivery directory on the maintainer workstation: `/home/tlinux/Downloads/aiopsterm-v0.1.4-2003b6cf/`.
- AppImage SHA-256: `7c8e66116c0aa454890c5224cd1f974be77b6ecd38687d1c351bc9f772a55de7`.
- deb SHA-256: `872d5ac628fd0e9f5579ccc15a67911d391765ff4a9500c66a8d32171190ff46`.
- Windows x64 installer SHA-256: `5f4840e584091efc5a1ba9afc0d480245a98f2434a3cc0ac0dedc8e5524765f8`.
- The delivery contains all five installers (AppImage, DEB, Windows EXE, macOS DMG and ZIP), platform signing/provenance records, platform checksums, and the final `SHA256SUMS.txt` and `release-provenance.json`.
- Verification evidence: `.cache/release-publish/v0.1.4/linux-2003b6cf/`, with CI logs and preparation status in its parent directory. Older packages in root `dist/` and earlier delivery directories are not this release.

The Linux CI build used GCC 11 and the Ubuntu 20.04 native-module baseline, the owned Codex package, Cline sidecar and Electron 31.7.7. Resource, ABI, launcher, startup and provenance audits passed for both installer formats. After download, the GitHub artifact digest, installer hashes and AppImage's internal compiled-output provenance were independently verified against the build revision.

Linux validation passed 8 packaged E2E cases and 71 application regression cases. Six conditional cases were not executed: four Windows-only cases and two opt-in live voice cases. [CI Build And Local Release Signing](../usage/local-release-signing.md) describes the FUSE-free AppImage test mode, native control channels and Windows keyboard fixture. Build and test success does not establish signing or notarization success; only the signing workflow's final manifests do.

Windows Authenticode signing completed on 2026-11-19 with publisher and trusted-timestamp verification for application components, the NSIS uninstaller and installer. Post-sign packaged tests passed 2 cases and skipped 6 Linux-only cases; the signed payload inventory remained unchanged during testing. The final manifest, log and transferred-installer verification are in `.cache/release-publish/v0.1.4/windows-final-2003b6cf/`. macOS Developer ID signing and Apple notarization completed on 2026-11-19 for both the application and DMG; stapler and Gatekeeper checks passed. Post-sign packaged tests passed 2 cases and skipped 6 Linux-only cases, with unchanged signed payload inventory. The final manifests, logs and transfer verification are in `.cache/release-publish/v0.1.4/macos-final-2003b6cf/`. Application notarization ID: `6f79096b-0e46-4500-bebd-ae39623f932c`; DMG ID: `eddc1925-1655-44bb-aa09-12ff21b8039a`. Temporary Apple network exceptions were restored and the local timestamp forwarding process was stopped. Final checksums for all five installers are published in `SHA256SUMS.txt`; `release-provenance.json` ties them to the common build commit and signing evidence.

Tests used isolated application data. The user's running application and terminals were not restarted, and all 42 existing `out/` files retained their pre-build hashes. The packaged IM changes were not loaded into the running Feishu connection. Start the new executable only after current tasks finish; switching executables does not roll back user data.

## Terminal Recovery Verification

Run the focused supervisor, persistence, real SSH/PTY and renderer suites documented in [Terminal Recovery Validation](ssh-session-persistence-test-plan.md). The Electron test in `tests/e2e/terminal-recovery.spec.ts` verifies both renderer reload with the same local process and full application restart with a new process. Switch native modules to Node before backend tests and Electron before desktop tests. Tabby and tmux checkouts remain reference-only outside the application source and package inputs.

## Local Signing Pipeline Verification

The operating commands are documented in [CI Build And Local Release Signing](../usage/local-release-signing.md). `prepare-local-signing.mjs` exports a verified input archive; `download-signing-bundle.mjs` binds downloads to a successful repository workflow run; `local-sign-release.mjs` signs a copy and tests the signed application before generating final provenance. `sign-windows-file.mjs` integrates the user certificate store and checks the signer and timestamp after each signature.

Run focused checks after changing this pipeline:

```bash
npx vitest run tests/regression/local-signing.test.ts tests/regression/release-gate.test.ts tests/package-config.test.ts
npm run typecheck
npm run audit:package-config
```

Tests cover commit/platform/version mismatches, added/removed/modified files, ASAR compiled provenance, dirty or mismatched builds, unlisted compiled output, executable modes, internal and escaping symlinks, archive round trips, copy isolation, and CI export ordering. ASAR lookup paths must use the host path separator even though manifest paths use forward slashes; real Windows validation exposed this distinction.

The 2026-09-08 implementation validation passed 35 focused checks on Linux, 16 signing/provenance checks on macOS, and 15 on Windows, with one POSIX permission/symlink case skipped on Windows. Type checking and package configuration audit passed. Native CLI preflight used explicitly synthetic bundles. A separate macOS probe completed Developer ID signing and secure timestamp verification, and the original locked keychain state was restored. Windows actual signing timed out waiting for SimplySign interactive authentication. These results do not establish completion of a GitHub-produced installer's end-to-end signing or notarization; record that result separately after a successful workflow run and local signing pass. Do not store machine passwords, tokens or private key material in fixtures or reports.
