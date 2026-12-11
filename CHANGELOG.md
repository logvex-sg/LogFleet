# Changelog

## 0.40.0 — local fleet release

- Added persistent dependency-aware missions with priorities, capability assignment, parallel stages, pause, cancellation, watchdogs, interrupted-task review, archiving and text reports.
- Connected named Warehouse deliveries to mission stages. Blueprint missions can plan bounded material transfers before building and verify every supported block afterward.
- Added named storage, verified stock checks and transfers, duplicate request prevention, container locks, and crash-safe review of uncertain work.
- Added searchable multi-worker desktop controls, capability editing, worker phases, mission and warehouse dashboards, manual verification context, and dark styling.
- Added profile-specific direct, SOCKS5 and optional local Tor gameplay transport. Proxy failures have explicit reasons and never switch to direct TCP. Authentication remains separate.
- Added validated local Ollama mission drafts, mission templates, backup and restore scripts, installer and diagnostic commands.
- Improved Elytra safety checks with a durability reserve, emergency landing trigger, loaded-terrain obstacle checks and ETA telemetry.
- Added a versioned profile migration with a private backup. Finished missions can be archived without losing their journals.
- Added bounded rotation for the optional local JSON monitor log.
- Added a local Minecraft protocol integration test for actual Mineflayer spawning through direct TCP and SOCKS5. The remaining Node and Python tests cover scheduling, IPC, parsing, transport and recovery.

See [README.md](README.md#known-limitations) for unsupported features and live compatibility limits. This release does not claim that every feature from the original 0.40.0 vision is complete.
