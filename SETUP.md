# MacDock setup guide

This guide takes you from a fresh Mac to a working phone dock. It covers
installing Node.js, downloading MacDock, pairing your phone, starting MacDock at
login, updating it, and removing it again. No programming experience is needed.

<p align="center">
  <img src="docs/screenshots/dock-dark.png" width="260" alt="MacDock dock on a phone">
</p>

MacDock is a small web server that runs on your Mac. Your phone opens a page on
the same Wi-Fi network and becomes the dock. There is no cloud account and
nothing is sent outside your network.

## Before you start

You need:

- A Mac running **macOS 13 (Ventura) or newer** — Apple silicon or Intel.
- **Node.js 20 or newer** (installed in Step 1).
- An **iPhone, iPad or Android phone** on the same Wi-Fi network as the Mac.
- Permission to install software on the Mac.
- About 10–15 minutes.

> **Network safety:** MacDock serves plain HTTP on your local network. Use it on
> a trusted home or office network, not on public Wi-Fi, and never forward its
> port through your router.

## Step 1 — Install Node.js

MacDock needs Node.js to run. Pick one of these options.

**Option A — official installer (easiest)**

1. Open <https://nodejs.org>.
2. Download the **LTS** macOS installer (`.pkg`).
3. Open the installer, click **Continue**, and finish.
4. Open **Terminal** and check the version:

```bash
node --version
npm --version
```

You should see `v20.x` or newer.

**Option B — Homebrew**

If you already use [Homebrew](https://brew.sh):

```bash
brew install node
node --version
```

If Terminal says `command not found: node`, close Terminal and open it again.
The installer adds Node to your `PATH`; a new window picks it up.

## Step 2 — Download MacDock

**Option A — clone with Git (recommended)**

```bash
git clone https://github.com/dakshanganesh2006/macdock.git
cd macdock
```

If macOS says the command line developer tools are required, let it install
them, then run the command again.

**Option B — download a ZIP**

1. Open <https://github.com/dakshanganesh2006/macdock>.
2. Click **Code → Download ZIP**.
3. Double-click the ZIP to unpack it.
4. Open Terminal and enter the folder. The unzipped folder is usually named
   `macdock-main`:

```bash
cd ~/Downloads/macdock-main
```

Put the folder somewhere permanent, such as `~/macdock` or
`~/Projects/macdock`. If you move it later and use autostart, reinstall the
launchd agent (Step 7).

## Step 3 — Install MacDock's dependencies

From inside the project folder:

```bash
npm install
```

This downloads the three small packages MacDock uses: Express, `ws` and
`qrcode`. There is no build step.

Optional check — list the apps MacDock can see:

```bash
npm run scan
```

## Step 4 — Start MacDock

```bash
npm start
```

The terminal prints something like:

```text
  MacDock is running

  Mac address:  http://Your-Mac.local:47823
  IP fallback:  http://192.168.1.42:47823
  Token:        a long random token
```

and draws a QR code for pairing.

What this means:

- **Mac address** usually works on iPhone and iPad.
- **IP fallback** is the same server by numeric address. Android Chrome often
  needs this because it cannot always resolve `.local` names.
- **Token** is the master pairing secret. Treat it like a password.

Keep this Terminal window open while you use MacDock. Press `Ctrl+C` to stop it.

**First run creates the `data/` folder** with your token, layout, paired
devices, cached icons and logs. Do not commit or share this folder.

### If macOS asks about incoming connections

Allow `node` (or the app that runs it, such as Terminal or iTerm) to accept
incoming connections. If you dismissed the prompt, open **System Settings →
Network → Firewall → Options** and allow `node`. On newer macOS versions, also
allow **Local Network** access if macOS asks.

### If port 47823 is already in use

Find the process using it:

```bash
lsof -nP -iTCP:47823 -sTCP:LISTEN
```

Stop that process, or run MacDock on another port:

```bash
npm start -- --port 47824
```

All phone URLs must then use `47824` instead of `47823`.

### Optional configuration

Copy the example file if you want to change defaults without typing environment
variables every time:

```bash
cp .env.example .env
```

Edit `.env` with any text editor. It documents `MACDOCK_PORT`,
`MACDOCK_DATA_DIR`, `MACDOCK_NO_QR` and `MACDOCK_NODE`. The `.env` file is
ignored by Git. You can also use flags:

```bash
npm start -- --port 47824   # another port
npm start -- --no-qr        # print the URL instead of a terminal QR code
```

## Step 5 — Pair your phone

1. Make sure the phone and the Mac are on the **same Wi-Fi**.
2. Turn off any VPN on the phone or Mac temporarily. Some VPNs block local
   network traffic.
3. Open the phone's **Camera** app and point it at the QR code in the terminal.
   On Android you can also use Google Lens.
4. Tap the link that appears. The phone pairs automatically and shows the dock.
5. Add the page to your home screen:
   - **iPhone/iPad:** tap **Share → Add to Home Screen → Add**.
   - **Android Chrome:** tap **⋮ → Add to Home screen → Add**.
6. Dismiss the pairing tip on the page.

If the camera cannot scan the code, open the printed address in the phone's
browser and enter the token shown in Terminal (or read it later with
`cat data/token`).

**If `.local` does not work**, use the printed **IP fallback** address, for
example `http://192.168.1.42:47823`. This is common on Android and on routers
that do not pass Bonjour names between devices.

Use the paired page or its Home Screen icon, not a plain bookmark. The Home
Screen app keeps the pairing that lets your phone control the Mac. Each phone
that scans the QR code is paired as a separate device, and all paired phones
share the same dock layout.

Pairing attempts are limited to 8 failures per 10 minutes per device. If you get
locked out, wait a few minutes and try the current token again.

## Step 6 — Use the dock

- **Tap an app** to open it or bring it to the front.
- **Swipe left/right** or tap the dots to change pages.
- **Long-press an app** (right-click on a computer) for **Focus on Mac**,
  **Quit app** and **Remove from dock**.
- **+** opens the app browser. Search by name or bundle identifier, then tap
  **Add**.
- **Edit** lets you reorder or remove apps. Tap an app to select it, then use
  the arrows or the bin.
- **Theme** switches between dark and light.
- The bottom bar controls volume, mute, media playback and display sleep.
- The red **power** button closes all open apps and locks the Mac. It asks for
  confirmation first. Save unsaved work before using it.

See the [README](README.md#3-use-the-dock) for more detail.

## Step 7 — Start MacDock automatically at login (recommended)

If `npm start` works, install the per-user launchd agent:

```bash
npm install          # if you have not already
npm run agent:install
```

The installer:

- checks Node and the dependencies,
- writes `~/Library/LaunchAgents/com.macdock.agent.plist`,
- starts MacDock immediately, and
- starts it again every time you log in, restarting it if it crashes.

You can close Terminal after this. Read the pairing information at any time:

```bash
tail -n 80 data/logs/macdock.out.log
cat data/token
```

Check that launchd is running it:

```bash
launchctl print gui/$(id -u)/com.macdock.agent | head -20
```

The agent runs only while you are logged in to the Mac. It does not run at the
login window or before you log in.

**Choose another port:**

```bash
MACDOCK_PORT=47824 npm run agent:install
```

**Node installed with nvm:** launchd does not read your shell profile, so give
it the absolute Node path:

```bash
MACDOCK_NODE="$HOME/.nvm/versions/node/v22.14.0/bin/node" npm run agent:install
```

**Preview without installing:**

```bash
DRY_RUN=1 bash scripts/install-agent.sh
```

**Stop it and remove autostart** (your data is kept):

```bash
npm run agent:uninstall
```

Do not run `npm start` and the launchd agent at the same time on the same port.

## Step 8 — Update MacDock

If you cloned the repository:

```bash
npm run agent:uninstall      # optional: frees the port
git pull
npm install
npm run agent:install
```

If you downloaded a ZIP, download the new ZIP, copy your `data/` folder into the
new folder if you want to keep the same token and layout, then run
`npm install` and restart.

After changing or upgrading Node, or moving the project folder, run
`npm run agent:install` again so the agent uses the correct paths.

## Step 9 — Permissions macOS may ask for

- **Automation** — media buttons and quitting apps use Apple Events. The first
  time, macOS asks whether Terminal/iTerm (or `node` when started by launchd)
  may control Music, Spotify or the target app. Allow it. You can review this in
  **System Settings → Privacy & Security → Automation**.
- **Accessibility** — normally not needed. MacDock locks the screen through the
  login service. The keyboard fallback (Control-Command-Q) needs Accessibility
  for the app running MacDock; see the README if locking fails.
- **Firewall / Local Network** — allow incoming connections so the phone can
  reach the server on port 47823.

MacDock does not need Full Disk Access and does not read your documents.

## Step 10 — Security and privacy

- The phone connection is **plain HTTP**, protected by the pairing token. Do not
  use MacDock on public Wi-Fi or expose it to the internet.
- `data/token` is the master secret. The QR code and the paired `/d/<deviceId>`
  links are credentials too. Anyone on your network with them can control the
  Mac.
- To **revoke all paired phones**, stop MacDock and delete the device list:

  ```bash
  npm run agent:uninstall      # or Ctrl+C if running in Terminal
  rm -f data/devices.json
  npm run agent:install        # or npm start
  ```

  Deleting the device list invalidates existing `/d/<deviceId>` links, but the
  master token still lets someone pair again. Rotate the token too if you want
  to cut every phone off completely.

- To **rotate the master token**, stop MacDock and delete the token as well:

  ```bash
  rm -f data/token
  npm run agent:install
  ```

  Then scan the new QR code. Your layout and icons are kept.

- All state stays in `data/` on your Mac. There is no telemetry and no cloud
  service.

## Step 11 — Troubleshooting

| Problem | What to try |
| --- | --- |
| `node: command not found` | Install Node.js (Step 1) and open a new Terminal window. |
| `npm install` fails | Check `node --version` is 20 or newer. |
| Phone shows “Can't reach your Mac” | Same Wi-Fi; VPN off; server running; firewall allows `node`; try the IP fallback. |
| `DNS_PROBE_FINISHED_NXDOMAIN` for `.local` | Use the IP fallback address printed by MacDock. |
| Nothing appears in the phone browser | Run `lsof -nP -iTCP:47823 -sTCP:LISTEN` and check the Terminal for errors. |
| “Port already in use” | Stop the other process or use `--port 47824`. |
| Pairing token wrong or expired | Use the current token from Terminal or `cat data/token`; wait if the rate limit locked you out. |
| An installed app is missing | Tap **+ → Rescan**; MacDock scans `/Applications`, `/System/Applications` and `~/Applications`. |
| Media buttons do nothing | Allow Automation for Terminal/iTerm/`node`; install Music or Spotify. |
| “Close all & lock” did not lock | See the README's lock troubleshooting (Shortcuts/Accessibility fallback). |
| Agent does not start after a Node upgrade | Run `npm run agent:install` again; check `data/logs/macdock.err.log`. |
| The Mac is asleep | MacDock cannot wake it over Wi-Fi. Keep the Mac awake while using the dock. |

For more detail, see the README's **Troubleshooting** section.

## Step 12 — Uninstall

Stop and remove autostart:

```bash
npm run agent:uninstall
```

Keep the token, layout and icons, or delete all MacDock data too:

```bash
bash scripts/uninstall-agent.sh --purge
```

Then delete the project folder and remove the MacDock icon from your phone's
home screen.

## Commands at a glance

| Command | What it does |
| --- | --- |
| `npm start` | Start MacDock in the current Terminal. |
| `npm start -- --port 47824` | Start on another port. |
| `npm run scan` | List the apps MacDock can see, then exit. |
| `npm run check` | Syntax-check the JavaScript. |
| `npm run agent:install` | Install and start the login agent. |
| `npm run agent:uninstall` | Stop and remove the login agent (keeps data). |
| `tail -n 80 data/logs/macdock.out.log` | Read the startup log and pairing details. |
| `cat data/token` | Print the master pairing token. |

MacDock is MIT-licensed. See [README.md](README.md) for features and how it
works, and [TESTING.md](TESTING.md) for the manual test checklist.
