# LogFleet 0.40.0

LogFleet is a local Minecraft fleet controller with a Python/Tkinter desktop and a Node.js/Mineflayer worker process. It runs bounded jobs and persistent missions for accounts and locations you control. The desktop has searchable multi-worker controls, mission and warehouse dashboards, construction import, travel controls, network diagnostics, and an event feed.

This release is usable for the supported workflows below. [Known limitations](#known-limitations) identify parts of the original 0.40.0 vision that are still unfinished. Confirm each destination server permits the accounts and automation you configure. Microsoft device approval and server verification remain manual.

## Install and start

Supported desktop systems: Linux (Debian, Ubuntu and Kali tested) and Windows 10/11 with Python Tkinter installed. macOS should run the Python/Tkinter interface, but has not been tested for this release. Node.js 22.13 or newer, npm, Python 3 and Tkinter are required on all systems. On Debian, Ubuntu or Kali, install Tkinter with `sudo apt install python3-tk`. Optional keyring storage uses `libsecret-tools`; optional Ollama and Tor run as separate local services.

```sh
./install.sh
./doctor.sh
./start.sh
```

`./install.sh` installs the locked Node dependencies. `./start.sh --cli` opens the command-line interface. `./update.sh` reinstalls dependencies after replacing the source. On Windows, install Node.js 22.13+ and Python 3 with Tkinter, open PowerShell in the extracted `LogFleet-0.40.0` folder, run `npm ci`, then run `python desktop.py`. The desktop controller and runtime data stay on your machine. Linux/macOS shell scripts are not required on Windows.

For detailed first-time installation, upgrades, backups, and troubleshooting on each operating system, see [INSTALL.md](INSTALL.md). LogFleet is distributed under the [MIT License](LICENSE).

## Accounts and worker controls

Add a profile with its Minecraft hostname, port, authentication mode and version. Microsoft authentication requests a device code; approve the verified account before it joins. Offline-mode server passwords can be kept for the session or in the operating-system keyring. Passwords and authentication caches are not stored in source files or sent to Ollama.

Select several workers in the left list to connect, stop, disconnect, assign capabilities or move in a walking formation. Worker rows show connection phase and health. **Stop all tasks** cancels active automation; **Disconnect all** also closes connections. The CAPTCHA / verification button shows the selected account's device code or server response for manual action. It does not solve challenges.

Capabilities are `builder`, `logistics`, `supply`, `transportation`, `stasis`, `maintenance` and `survey`. They filter mission assignment; only the job actions described below have executable behavior. Assign multiple capabilities to one worker as needed.

## Missions

Select workers, add stages in the Missions tab, set each stage's capability, priority, timeout and prerequisite stage IDs, then create and start the mission. Independent stages can run on different idle workers. The scheduler connects selected offline accounts, checks capabilities, persists checkpoints, and pauses after an interrupted or failed stage. Pause stops new stages from starting; cancel stops active jobs. Review the saved job and world effects before skipping an interrupted action.

Stages support bounded job actions such as walk, inspect, verify, place, mine, stock, withdraw, deposit, equip and eat. A **deliver** stage uses two named Warehouse locations and an item count of 1–64. It waits for the warehouse transaction to complete before its dependent stages start. Delivery uses selected supply or logistics workers on the same server. The mission export button writes a readable report with worker assignments, material deliveries, stage states, errors and recorded times. Finished missions can be archived; the archived journal remains in the private data directory.

Use **Load template** and **Save template** for reusable JSON stage graphs. The files in [examples](examples/) show the schema. Ollama can propose a restricted mission draft, but it never starts a mission or runs commands on its own; normal validation and operator action still apply.

## Construction

The Construction dialog imports JSON blueprints, Litematica, Sponge v2/v3 schematics and vanilla structure NBT. Enter one shared origin and transform. The importer reports unsupported block states, fluids, entities and block entities instead of attempting an inaccurate build. It limits input to 16 MB compressed, 32 MB expanded, one million scanned cells and 100,000 non-air blocks. A build job has at most 4,096 steps.

**Create mission** divides the supported plan into batches and adds final read-only verification stages. Matching existing blocks are skipped during placement. An unexpected occupied block, unloaded target, missing support or missing item stops the job for review. Verification checks each supported block after the build batches finish and reports the expected and actual block on mismatch.

For planned material delivery, index the source and build-site chest or barrel in Warehouse. In Construction, enter the build-site supply coordinates and select the named source storage. Select a builder and a supply or logistics worker on that server. The generated mission delivers material in bounded transfers before each build batch. It supports up to 128 mission stages; split larger projects or prefill the supply chest. This workflow does not forecast existing matching blocks or dynamically replenish during construction.

## Warehouse and workforce

Warehouse indexes named storage containers by server and coordinates. A request transfers 1–64 ordinary items through stock check, withdrawal and deposit actions. It checks worker and container counts after a transfer, prevents duplicate active requests, and locks each container across fleet workers. A crash or interrupted transfer is held for inspection of both containers and the worker inventory. Review cannot skip a transfer while its job is still running. Shulker contents, metadata-bearing items and automatic sorting remain unsupported.

The Workforce tab runs a persistent sequence of bounded jobs and kit transfers. An uncertain in-flight step is not replayed after restart. Inspect the saved checkpoint, then resume or explicitly skip and archive it. New jobs cannot overwrite unfinished checkpoints. Use only your own blocks and containers in an authorized area.

## Travel, network and AI

Walking routes use Mineflayer Pathfinder. Flight supports one worker, coordinates, Elytra equipment, optional rockets, durability reserve, loaded-terrain obstacle checks, safe landing search and ETA telemetry. It stops when the route is unknown or unsafe. Walking formation controls move selected workers to distinct grid-spaced destinations. Group Elytra travel and automatic flight resupply are not implemented.

Network mode is configured per offline profile: direct TCP, a no-auth SOCKS5 proxy, or optional Tor through a local SOCKS5 listener at `127.0.0.1:9050`. Tor requires an explicit confirmation that the destination permits it. A failed proxy connection never falls back to direct TCP. Authentication uses its existing separate transport. The Network tab's **Test transport** button opens and closes a pre-login TCP route and reports setup time; it does not prove Minecraft login or server permission. Direct and SOCKS5 gameplay transport were tested against a local protocol server. Tor was tested only for a pre-login TCP connection to a public test destination. Tor's [SOCKS specification](https://spec.torproject.org/socks-extensions) describes proxy-side hostname handling.

To run Tor on Debian or Kali, install the `tor` package using your system package manager and start its local SOCKS service. The listener must be on `127.0.0.1:9050` and reach `Bootstrapped 100% (done)` before selecting Tor in a profile. Tor can be slow or refused by the destination. The Tor setup timeout defaults to 60 seconds; direct and SOCKS5 default to 15 seconds. No identity rotation, ban evasion or verification bypass is provided.

Ollama is optional. Set `LOGFLEET_OLLAMA_URL` to a local HTTP origin to change its port; remote model endpoints are rejected. The deterministic mission scheduler works without a model. AI drafts are validated structured proposals. AI chat, if enabled, is limited to approved participants and excludes credentials from prompts.

## Data, maintenance and tests

Profiles, authentication cache, mission and warehouse journals, and optional AI memory live under `LOGFLEET_HOME` or `~/.local/share/logfleet-core`, outside the source directory. Stop LogFleet before copying or restoring data. Use `./backup.sh /path/to/backup` and `./restore.sh /path/to/backup`. Legacy profile arrays migrate to a versioned file with a private `.v0.bak` backup. Keep the data directory private. Optional `LOGFLEET_MONITOR_LOG` writes local JSON action and status records without raw passwords or chat messages; it rotates at 5 MB to one `.1` backup.

```sh
npm test
python3 -m unittest discover -s test -p 'test_*.py'
xvfb-run -a python3 test/desktop_smoke.py
./doctor.sh
```

The Node suite includes scheduler, crash recovery, inventory and transport tests, plus a local Minecraft protocol server that checks actual Mineflayer spawning through direct TCP and SOCKS5. The Python suite checks importer limits and formats; the desktop smoke test exercises Tkinter and controller IPC. These checks do not prove in-world construction, container behavior or flight physics on a full Minecraft server.

## Known limitations

- Distributed worker services, secure LAN pairing and cross-machine scheduling are not implemented. Run the controller and workers on one computer.
- Large schematic processing still loads a bounded plan into memory; million-block streaming is not implemented.
- Automatic equipment policies, regear from storage, death recovery, shulker packing, stock forecasting and dynamic construction replenishment are not implemented.
- Group Elytra travel, rocket resupply and Nether route profiles are not implemented. Flight remains heuristic and needs a permitted live server test.
- The desktop has mission, stock, travel, network, AI and diagnostics controls, but it does not have every requested dedicated workspace or a graphical dependency editor.
- Server-specific login, CAPTCHA handling, anticheat behavior, actual placement, container transfers and live flight have not been verified. Use the local test environment and your own permitted server before operational use.
- `npm audit --omit=dev` reports a moderate transitive `uuid` advisory through Minecraft authentication/protocol dependencies; it reports no high or critical findings. The affected API methods and patched versions are described in the [upstream advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq). A dependency override has not been applied without Microsoft authentication compatibility testing.
