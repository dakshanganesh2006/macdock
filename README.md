# MacDock

MacDock turns an old phone into a dock for your Mac. Open a web page on the
phone, tap an app icon, and the app opens or comes to the front on your Mac.
Everything runs on your own Mac and your own Wi-Fi. There is no cloud, no
account, no app store and no build step.

- Real macOS app icons and names
- Launch or focus apps with one tap
- Running indicators and a long-press action sheet
- Quit a running app (with confirmation)
- Search, add, remove and reorder favourites
- Up to 10 pages of 20 apps
- Volume, mute, play/pause, next/previous for Music or Spotify, and display sleep
- Close all open apps and lock the Mac in one action (with confirmation)
- Dark and light themes, portrait and landscape, iPhone safe areas
- Pairing token in the terminal, plus a QR code
- Reconnects automatically after Wi-Fi hiccups or a Mac restart
- Optional launchd agent so MacDock starts when you log in

MacDock is free and open source under the [MIT licence](LICENSE).

**New to MacDock? The [complete setup guide](SETUP.md) walks through Node.js,
pairing, autostart and uninstall, step by step.**

## Screenshots

<p align="center">
  <img src="docs/screenshots/dock-dark.png" width="280" alt="MacDock dock in dark theme">
  <img src="docs/screenshots/dock-light.png" width="280" alt="MacDock dock in light theme">
</p>

<p align="center">
  <img src="docs/screenshots/dock-landscape.png" width="640" alt="MacDock dock in landscape orientation">
</p>

| Add apps | App actions | Edit the dock | Close all &amp; lock |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/app-browser.png" width="190" alt="Searching for an app to add"> | <img src="docs/screenshots/app-actions.png" width="190" alt="Long-press actions for a running app"> | <img src="docs/screenshots/edit-mode.png" width="190" alt="Editing and reordering dock apps"> | <img src="docs/screenshots/close-all-lock.png" width="190" alt="Close all apps and lock confirmation"> |

Screenshots use an iPhone-sized viewport at 2× resolution.

## Tech stack

- **Server:** Node.js 20+, [Express](https://expressjs.com) for HTTP and
  [`ws`](https://github.com/websockets/ws) for live running-app updates.
- **Phone UI:** plain HTML, CSS and JavaScript in `public/`, served as an
  installable home-screen web app. No framework, bundler or build step.
- **macOS integration:** `open`, AppKit via JavaScript for Automation
  (`osascript -l JavaScript`), `sips`, `pmset`, `plutil`, `ioreg`, and the
  login framework for locking the screen.
- **Storage:** small JSON files in `data/` (token, devices, layout) plus cached
  PNG icons. No database.
- **Autostart:** a per-user launchd LaunchAgent (`scripts/install-agent.sh`).
- **Runtime dependencies:** `express`, `ws` and `qrcode` only.

## What you need

- A Mac running macOS 13 or newer
- Node.js 20 or newer. The current Node.js LTS from <https://nodejs.org> is the
  easiest choice. Homebrew (`brew install node`) works too.
- A phone and a Mac on the **same Wi-Fi network**
- About two minutes

MacDock serves plain HTTP on your local network. Use it only on a home or other
trusted network, not on public Wi-Fi. The pairing token protects the app, but
the connection itself is not encrypted.

## 1. Start MacDock on the Mac

Open **Terminal**, then go to the folder that contains this README. If you
downloaded the folder to your Downloads folder, for example:

```bash
cd ~/Downloads/macdock
```

Install the three small local dependencies:

```bash
npm install
```

Start the server:

```bash
npm start
```

The terminal now prints something like this:

```text
  MacDock is running

  Mac address:  http://Your-Mac.local:47823
  IP fallback:  http://192.168.1.23:47823
  Token:        a long random token
  ...
```

Keep this Terminal window open while you use MacDock. Press `Ctrl+C` to stop it.

> The first run creates a random master token in `data/token`. Treat that file,
> and the QR code in the terminal, like a password.

## 2. Pair your phone

### Easiest: scan the QR code

1. Put the phone on the same Wi-Fi as the Mac.
2. Open the phone's **Camera** app and point it at the QR code in the terminal.
3. Tap the link that appears. MacDock opens and pairs this phone automatically.
4. On iPhone, tap **Share → Add to Home Screen** so it is one tap next time.

The QR code opens a URL like `http://Your-Mac.local:47823/pair?t=…`. If the
phone cannot resolve the `.local` name, use the **IP fallback** address printed
in the terminal instead.

### Or type the token

1. On the phone, open the **Mac address** (or **IP fallback**) shown in the
   terminal.
2. Type or paste the **Token** from the terminal.
3. Tap **Pair with my Mac**.

### Add to Home Screen (important on iPhone)

After pairing, the address bar contains a long device URL such as
`http://Your-Mac.local:47823/d/abc123…`. That URL is the durable pairing
credential. Add **that page** to the Home Screen:

1. Open the MacDock page (the dock, not the pairing form).
2. Tap **Share**.
3. Tap **Add to Home Screen**.
4. Name it “MacDock” and tap **Add**.

Do not use **Add Bookmark**. A bookmark to the wrong page may ask you to pair
again. If the home-screen icon ever shows the pairing form, open the QR link
from the terminal again, then remove and re-add the home-screen icon from the
dock page.

Keep the home-screen URL private: anyone on your Wi-Fi who has it can open your
MacDock page.

## 3. Use the dock

- **Tap an app** to open it or bring it to the front.
- **Swipe left/right** (or tap the dots) to change pages.
- **Long-press an app** (or right-click on a computer) to open the action sheet.
  From there you can open, quit a running app, or remove it from the dock.
- **Edit** lets you tap an app, then use the arrows to reorder it or the bin to
  remove it.
- **+** opens the app browser. Search by name or bundle identifier, then tap
  **Add**. **Rescan** looks at your applications again after installing or
  removing an app.
- **Theme** switches between dark and light.
- The bottom bar controls Mac volume, mute, media playback and display sleep.
  Play/pause, next and previous go to Spotify if it is running, otherwise to
  Music.
- The red **power** button in the top-right closes every open app (Finder is
  left alone) and locks the Mac. It always asks for confirmation first, because
  unsaved work can be lost. Apps that have unsaved changes may keep a save
  dialog open behind the lock screen; their content is safe until you choose.

The layout is saved on the Mac in `data/layout.json`. It is shared by every
paired phone.

## 4. Start MacDock automatically at login (optional)

If `npm start` works, you can install a per-user launchd agent so MacDock starts
when you log in and restarts if it crashes.

```bash
npm install          # if you have not already
npm run agent:install
```

The installer checks Node, writes
`~/Library/LaunchAgents/com.macdock.agent.plist`, and starts the agent. It
prints the address and log locations. Read the first-run output with:

```bash
tail -n 80 data/logs/macdock.out.log
```

The token is also in:

```bash
cat data/token
```

To choose another port:

```bash
MACDOCK_PORT=47824 npm run agent:install
```

If Node is installed with `nvm` and the script cannot find it, give it the
absolute path:

```bash
MACDOCK_NODE="$HOME/.nvm/versions/node/v22.14.0/bin/node" npm run agent:install
```

The installer prefers the stable Homebrew paths (`/opt/homebrew/bin/node` or
`/usr/local/bin/node`). If you change or remove Node later, run the installer
again.

Preview the generated launchd file without installing anything:

```bash
DRY_RUN=1 bash scripts/install-agent.sh
```

Stop it and remove autostart (your token, layout and icons are kept):

```bash
npm run agent:uninstall
```

To also delete all MacDock data:

```bash
bash scripts/uninstall-agent.sh --purge
```

## Configuration

Command-line options:

| Option | Meaning |
| --- | --- |
| `--port 47823` | Port to listen on (default `47823`) |
| `--no-qr` | Print the pairing URL instead of a terminal QR code |
| `--scan-only` | Print detected apps and exit (no server) |

Environment variables:

| Variable | Meaning |
| --- | --- |
| `MACDOCK_PORT` / `PORT` | Port, if no `--port` is given |
| `MACDOCK_DATA_DIR` | Data folder (default `./data`) |
| `MACDOCK_NO_QR=1` | Same as `--no-qr` |
| `MACDOCK_NODE` | Node binary used by the launchd installer |

Copy `.env.example` to `.env` to set these without shell exports. `.env` is
ignored by git; MacDock never needs it, because every value has a default.

Useful commands:

```bash
npm start                  # start on port 47823
npm start -- --port 47824  # start on another port
npm run scan               # list discovered apps and exit
npm run check              # syntax-check all JavaScript
npm run icons              # regenerate the local PNG app icons
```

## Troubleshooting

### The phone cannot reach the Mac

1. Confirm both devices are on the **same** Wi-Fi. Guest networks often isolate
   devices from each other.
2. Turn off any VPN on the phone or Mac temporarily.
3. Try the **IP fallback** address printed in the terminal instead of the
   `.local` address. Some routers do not pass Bonjour/mDNS names between
   devices.
4. Make sure MacDock is still running in Terminal. If you closed Terminal, run
   `npm start` again or install the launchd agent.
5. On the Mac, check that the server is listening:

   ```bash
   lsof -nP -iTCP:47823 -sTCP:LISTEN
   ```

6. On iPhone, open **Settings → Wi-Fi → (your network) → Configure IP** and make
   sure the phone has a normal DHCP address. Very old “Private Wi-Fi Address”
   quirks are rare, but toggling it off for this network can help diagnose a
   problem.

### macOS asks about incoming connections (Firewall)

The first time MacDock listens, macOS may ask whether `node` (or Terminal)
should accept incoming network connections. Click **Allow**.

If you dismissed the prompt, open **System Settings → Network → Firewall →
Options**, find `node` (or Terminal), and allow incoming connections. If you use
a third-party firewall, allow local TCP port `47823`.

macOS may also ask for **Local Network** access. Allow it for the app that runs
MacDock (Terminal, iTerm, or the launchd agent) under **System Settings →
Privacy & Security → Local Network**.

### Quit or media controls do nothing, or macOS asks about Automation

Quitting another app and controlling Music/Spotify uses Apple Events. macOS
will ask for permission the first time. Allow the prompt. If it does not appear,
or you clicked Don't Allow, open:

**System Settings → Privacy & Security → Automation**

Then enable the app that started MacDock (usually **Terminal** or **iTerm**)
under the Music, Spotify and/or the target app. When MacDock runs from launchd,
look for **node** or **osascript** in that list instead. If the target app is not
listed, send one quit or media command and check again.

Media buttons need Music or Spotify installed. If neither is running, MacDock
starts Music for a playback command.

### The pairing token is wrong or the page says “Pairing expired”

- The token is printed in the MacDock terminal after `Token:`.
- If MacDock is running from launchd, read it with `cat data/token`.
- Pairing attempts are limited to 8 failures per 10 minutes per device. Wait a
  few minutes if you are locked out.
- If you deliberately changed the token, old pages must pair again. Open the new
  QR link from the terminal.

### I need to revoke a phone or start over

The `/d/<deviceId>` URL is a long-lived pairing credential. To revoke all
existing home-screen URLs:

```bash
# Stop MacDock first (Ctrl+C, or npm run agent:uninstall)
rm -f data/devices.json
# Optional: also rotate the master token
rm -f data/token
# Start again and scan the new QR code
npm start
```

Your layout and cached icons are kept. Delete `data/layout.json` to reset the
dock, or the whole `data` folder to remove everything.

### The dock is empty or an installed app is missing

Tap **Rescan**. MacDock scans `/Applications`, `/System/Applications` and
`~/Applications` (a few levels deep). Very unusual bundles without a readable
`Info.plist` or `.icns` still appear, with a coloured letter tile instead of an
icon.

### An icon is blank

MacDock asks `sips` to make a 256 px PNG from the app's `.icns` and caches it in
`data/icons`. A blank tile means the app has no usable icon file, not that the
app is broken. Rescanning rebuilds missing icons.

### “Port already in use”

Another process (often an older MacDock) is using the port:

```bash
lsof -nP -iTCP:47823 -sTCP:LISTEN
```

Stop that process, or start on another port with
`npm start -- --port 47824` and open that port instead.

### After a macOS update or Node upgrade

Re-run the launchd installer so the saved absolute Node path is current:

```bash
npm run agent:install
```

### “Close all & lock” does not lock the screen

MacDock first asks macOS's login service to lock the screen. If that is
unavailable, it looks for a Shortcut named **Lock Screen**, then falls back to
the Control-Command-Q keyboard shortcut.

If none of those work, the phone shows a warning and leaves the Mac unlocked.
Check that:

- You are logged in to the Mac's graphical session (not at the login window).
- The Mac is awake and its screen is not already being controlled by another
  tool.
- For the keyboard fallback, **System Settings → Privacy & Security →
  Accessibility** allows the app that runs MacDock (`node`, Terminal or iTerm).
- For the Shortcuts fallback, open **Shortcuts** and make a shortcut named
  exactly `Lock Screen` that uses the **Lock Screen** action.

Closing apps uses AppKit directly, so it does not need a separate Automation
prompt for each app. Finder stays open on purpose, and apps with unsaved changes
may keep their save dialog open.

### The Mac went to sleep

MacDock cannot wake a sleeping Mac over Wi-Fi. Keep the Mac awake (for example
with a display-off setting) if you want the dock to work all day. The **sleep**
button in MacDock only turns the display off; it does not shut down the Mac.

## How it works

- The server scans app bundles at startup and exposes only opaque 16-hex IDs.
  The phone can never send a raw path or app name.
- Launching uses `open -a <real path>`; quitting uses a validated bundle ID with
  AppleScript. Both use `execFile` and argument arrays, never a shell string.
- **Close all & lock** enumerates regular apps through AppKit and asks each one
  to terminate gracefully (no force-quit, Finder excluded), then locks the
  screen through the login framework, a `Lock Screen` Shortcut, or the
  Control-Command-Q shortcut. The lock request is also sent from a detached
  process, so it still happens if quitting Terminal ends a manually started
  server.
- Running apps are detected by matching process command lines against each
  bundle's `Contents/MacOS/` prefix and are pushed over a WebSocket.
- Icons are extracted lazily with `sips` and cached as PNGs.
- Requests must come from a private/local address and carry the pairing token.
  The Host header is checked against the Mac's `.local` name and local IPs to
  blunt DNS-rebinding attacks.
- The app shell is served at `/d/<deviceId>` and embeds the token in a nonce-
  protected page. That is what lets an iPhone home-screen web app keep working
  even though iOS may give it separate storage.
- The page has a strict Content-Security-Policy, loads only local assets, and
  uses no service worker and no Wake Lock.

## Files

```text
server/          Express server, app scanner, auth, persistence, WebSocket
public/          HTML, CSS and JavaScript served to the phone
public/assets/   Bundled icons, styles and the no-build frontend
scripts/         launchd install/uninstall and icon generator
data/            Created at runtime: token, layout, devices, icons, logs
docs/screenshots/  Screenshots used in the README and setup guide
.env.example     Optional environment overrides
README.md        This guide
SETUP.md         Complete step-by-step setup guide
TESTING.md       Manual test checklist
LICENSE          MIT licence
```

`data/`, `.env` and `node_modules/` are ignored by git.
