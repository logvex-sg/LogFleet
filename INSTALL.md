# LogFleet installation guide

LogFleet runs the desktop on Linux and Windows. macOS is expected to work with Python Tkinter, but has not been tested for this release. It needs Node.js 22.13 or newer, npm, Python 3 and Tkinter. It does not need a Minecraft server to open the desktop.

## Linux: Debian, Ubuntu and Kali

### Install prerequisites

Open a terminal and install Python, Tkinter, Git, and Node.js. The NodeSource setup below installs the current Node.js 22 release line; use another maintained Node.js release if your environment already provides 22.13+.

```bash
sudo apt update
sudo apt install -y ca-certificates curl git python3 python3-tk
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version
npm --version
python3 --version
```

Check that Node reports `v22.13.0` or newer.

### Download and install LogFleet

```bash
git clone https://github.com/logvex-sg/LogFleet.git
cd LogFleet
./install.sh
./doctor.sh
./start.sh
```

`install.sh` installs dependencies from the lockfile. `doctor.sh` checks Node dependencies and Tkinter. The first launch opens the desktop. To use the command line instead, run `./start.sh --cli`.

### Optional Linux features

- Keyring password storage: `sudo apt install libsecret-tools`
- Local AI planning: install Ollama using its official instructions, start Ollama, then set `LOGFLEET_OLLAMA_URL` if it does not listen on `http://127.0.0.1:11434`.
- Tor transport: install Tor from your distribution and enable a local SOCKS5 listener at `127.0.0.1:9050`. Use it only when the destination server permits Tor connections.

## Windows 10 and 11

### Install prerequisites

1. Install Node.js 22.13 or newer from [nodejs.org](https://nodejs.org/). The installer includes npm.
2. Install Python 3 from [python.org](https://www.python.org/downloads/windows/). In the installer, enable **Add python.exe to PATH** and the **tcl/tk and IDLE** feature so Tkinter is included.
3. Install Git for Windows from [git-scm.com](https://git-scm.com/download/win).
4. Open PowerShell and check `node --version`, `npm --version`, and `python --version`.

If `python` is unavailable but the Python launcher is installed, use `py` in the commands below.

### Download and install LogFleet

```powershell
git clone https://github.com/logvex-sg/LogFleet.git
Set-Location LogFleet
npm ci
python -c "import tkinter; print('Tkinter OK')"
python desktop.py
```

The Windows desktop is started directly with Python. The Bash scripts (`install.sh`, `start.sh`, `doctor.sh`, `update.sh`) are for Linux and macOS shells.

To use the command line, run `node src/cli.js`. To run checks, use `npm test` and `python -m unittest discover -s test -p 'test_*.py'` from PowerShell.

## macOS

macOS support is not verified for this release. The app should run if Node.js, Python and Tkinter are installed; use this as a manual setup and expect OS-specific issues.

1. Install Xcode Command Line Tools: `xcode-select --install`.
2. Install a maintained Node.js release 22.13+ and Python 3. On Homebrew, `brew install node@22 python-tk` may be used where those formulas are available. Confirm Tkinter is available in the Python installation you will run.
3. In Terminal, clone and install:

```bash
git clone https://github.com/logvex-sg/LogFleet.git
cd LogFleet
npm ci
python3 -c 'import tkinter; print("Tkinter OK")'
./doctor.sh
./start.sh
```

If Tkinter import fails, install a Python distribution that includes Tcl/Tk, then rerun the check. macOS has no tested keyring integration in this release.

## First launch

1. Add a worker profile with its Minecraft hostname, port, account type and client version.
2. Select the worker and press **Connect selected**. Microsoft sign-in shows a device code; complete the approval yourself and approve the verified account in LogFleet.
3. Complete any server login or verification challenge manually.
4. Assign worker capabilities, then create a small mission in an area and on a server where automation is permitted.
5. Start with a simple walk or inspection stage before trying inventory transfers or construction.

LogFleet does not solve CAPTCHAs or bypass server checks. A successful network diagnostic only confirms the TCP route; it does not confirm Minecraft login, server permission, or in-world job behavior.

## Update

From the cloned source directory, pull the version you want and reinstall the pinned dependencies:

```bash
git pull --ff-only
./update.sh
```

On Windows PowerShell:

```powershell
git pull --ff-only
npm ci
python desktop.py
```

Back up runtime data before upgrading if you need to preserve accounts and mission state.

## Data, backup and restore

Runtime data is stored outside the source tree at `~/.local/share/logfleet-core` on Linux/macOS and `%USERPROFILE%\.local\share\logfleet-core` on Windows. Set `LOGFLEET_HOME` to use another directory. Profile data includes authentication cache and should be kept private.

On Linux/macOS, stop LogFleet before copying data, then use:

```bash
./backup.sh /path/to/backup-folder
./restore.sh /path/to/backup-folder
```

The restore script refuses to overwrite an existing data directory. On Windows, close LogFleet and copy the data folder using File Explorer or PowerShell. Move the current folder aside before restoring a backup.

## Troubleshooting

- **Node version error:** install Node.js 22.13+ and reopen the terminal so PATH updates.
- **Tkinter import error on Linux:** install `python3-tk` with your distribution package manager.
- **Tkinter import error on Windows:** modify the Python installation and add Tcl/Tk, or reinstall Python with that feature.
- **`npm ci` fails:** check network access and rerun `npm ci` from the directory containing `package-lock.json`.
- **Desktop opens but no workers connect:** check the host, port, version and server rules. Confirm manual account verification and inspect the desktop event feed.
- **Profile migration error:** the original profile file is retained as `profiles.json.v0.bak` after automatic migration. Restore from backup if the migration cannot read the old file.
- **Proxy error:** confirm the local proxy is listening and that the server permits proxy connections. Proxy failures never fall back to a direct connection.

## Verify the installation

Linux/macOS:

```bash
npm test
python3 -m unittest discover -s test -p 'test_*.py'
./doctor.sh
```

Windows PowerShell:

```powershell
npm test
python -m unittest discover -s test -p 'test_*.py'
node src/cli.js --doctor
```

The local protocol integration test uses an offline local test server. It does not verify a public server or live construction and flight behavior.
