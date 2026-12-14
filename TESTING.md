# MacDock test checklist

This is the manual test plan for MacDock. Work through it on the Mac that will
run the dock, then repeat the phone items on the actual phone. The automated
smoke commands use `curl` and the token created on first run.

Tested during development on macOS 27.2.1 with Node.js 26.7.0 and Chromium.
A physical iPhone test is still recommended for Safari, Home Screen and TCC
prompts.

## 0. Before you start

- [ ] `node --version` is 20 or newer.
- [ ] `npm install` completes without vulnerabilities or errors.
- [ ] `npm run check` prints no syntax errors.
- [ ] `npm run scan` lists apps from all three application folders.
- [ ] `npm start` prints the `.local` address, at least one IP fallback (when on
      Wi-Fi), the token, and a scannable QR code.

Use two terminal tabs: one for the server, one for the commands below.

```bash
cd "/path/to/macdock"
TOKEN="$(cat data/token)"
BASE="http://127.0.0.1:47823"
```

## 1. Security and pairing

### 1.1 Reject requests without a token

- [ ] `curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/bootstrap"` prints
      `401`.
- [ ] The same request with `-H 'X-MacDock-Token: wrong'` prints `401`.
- [ ] `curl -s -H "X-MacDock-Token: $TOKEN" "$BASE/api/health"` prints JSON with
      `"ok":true`.
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: evil.example' -H
      "X-MacDock-Token: $TOKEN" "$BASE/api/bootstrap"` prints `403`.
- [ ] A request with `Host: Your-Mac.local` and the real token works.

### 1.2 Pair with the token

- [ ] Open `http://127.0.0.1:47823/` in a private window. The “Pair this phone”
      form appears.
- [ ] Submit a wrong token. The form returns with “That token is not correct.”
      and the page contains no app data.
- [ ] Submit the real token. The browser lands on `/d/<32 hex characters>` and
      the dock loads.
- [ ] Open `/pair?t=<real token>` in a fresh private window. It pairs
      immediately and redirects to `/d/<deviceId>`.
- [ ] Open `/pair?t=nope`. It returns `401` and shows the error form.
- [ ] Repeat wrong tokens 9 times. The 9th request is rate-limited (`429` / “Too
      many pairing attempts”). Wait 10 minutes or restart the server to clear
      the in-memory limit.
- [ ] `/d/00000000000000000000000000000000` redirects to `/` (unknown device).
- [ ] `/d/<deviceId>/assets/styles.css` loads; the same URL with an unknown
      device ID returns `404`.
- [ ] `/d/<deviceId>/icon/<bad-id>` returns `404`; a valid app ID returns a
      `256×256` PNG (`file`/`sips -g pixelWidth -g pixelHeight`).

### 1.3 App IDs only

- [ ] `POST /api/apps/a58c3dcaf497f5c0/launch` with a made-up 16-hex ID returns
      `404`.
- [ ] A URL containing a raw path such as
      `/api/apps/%2FSystem%2FApplications%2FCalculator.app/launch` returns
      `404`.
- [ ] No API endpoint accepts an app name or path as the identifier.

## 2. First-run and empty states

- [ ] With an empty `data/layout.json`, the app shows the **Your dock is empty**
      card with **Add apps** and **Rescan apps**.
- [ ] After adding the first app, the empty card is replaced by the dock.
- [ ] Stop the server and reload the page that is already paired. The loading
      state changes to **Can't reach your Mac**, with **Try again** and
      **Pair this device**.
- [ ] Start the server again, tap **Try again**, and the dock returns without a
      browser reload.
- [ ] On a phone with no apps scanned (or a temporarily unreadable
      `/Applications`), the empty state says **No apps found** and Rescan is
      available.

## 3. Dock and app browser

- [ ] The dock shows the real icon and display name for each added app.
- [ ] Apps without a usable icon show a coloured letter tile instead of a broken
      image.
- [ ] The **+** button opens the full-screen Add apps sheet, focuses the search
      field, and lists apps alphabetically.
- [ ] Search matches both display name and bundle identifier, is case-insensitive
      and shows “No matches” when nothing matches.
- [ ] **Add** adds the app, changes the row to **Added**, shows a toast, and the
      app appears on the dock.
- [ ] Closing and reopening the sheet keeps the search field empty and the list
      current.
- [ ] **Rescan** spins while scanning, reports the new app count, and preserves
      valid favourites. Apps that disappeared are removed from the saved layout.
- [ ] Adding more than 20 apps creates a second page. Dots appear and are
      tappable. Swiping left/right also changes pages.
- [ ] The server rejects a layout with more than 10 pages or more than 20 apps
      on a page (`400`).
- [ ] The server rejects duplicate IDs and unknown IDs (`400`). The client never
      sends stale IDs after a rescan.

## 4. Editing the layout

- [ ] Tap **Edit**. The button becomes a checkmark and **Done**, the controls bar
      is replaced by the edit bar, and a short instruction toast appears.
- [ ] Tap an app. It is outlined and shows a checkmark; the edit bar shows its
      name and running state.
- [ ] The left arrow is disabled for the first app and the right arrow is
      disabled for the last app.
- [ ] Move an app left and right. The order changes immediately and survives a
      page reload.
- [ ] Remove the selected app. A toast with **Undo** appears; Undo restores the
      previous order.
- [ ] Removing the last app returns to the empty state and leaves edit mode.
- [ ] Tap **Done**. The controls bar returns and taps now launch apps.
- [ ] While editing, tapping an app must not launch it.

## 5. Launch, focus, running indicator and quit

- [ ] Tap a closed app. A spinner appears on the tile and the app opens on the
      Mac.
- [ ] Tap the same app again. It is brought to the front rather than opened a
      second time.
- [ ] While the app is running, its tile shows a green dot. The dot clears when
      the app quits.
- [ ] A second online client (another browser tab or phone) receives the running
      change over the WebSocket within a few seconds.
- [ ] Long-press a running app (right-click also works on a desktop browser).
      The action sheet says **Running on your Mac**, and offers **Focus on
      Mac**, **Quit app**, **Remove from dock** and **Cancel**.
- [ ] Long-press a stopped app. It offers **Open on Mac**, **Remove from dock**
      and **Cancel**, with no Quit item.
- [ ] Tap **Quit app**. A confirmation dialog appears with the app name,
      unsaved-work warning, **Cancel** and **Quit**.
- [ ] Cancel closes the dialog without quitting.
- [ ] Confirm Quit. The app quits, the tile spinner runs briefly, and the green
      dot disappears.
- [ ] If macOS shows an Automation alert, allow it. Then quit again and confirm
      it works without a prompt.
- [ ] Deny the Automation prompt once (or revoke it in System Settings) and quit
      again. The UI explains that Automation permission is needed instead of
      silently failing.
- [ ] Try to quit an app with unsaved changes. The app's own save dialog takes
      over; MacDock should not hang indefinitely.

## 6. Mac controls

- [ ] Volume shows the Mac's current level. Dragging the slider changes the Mac
      volume and the label.
- [ ] The mute button mutes and unmutes. Its icon and label change, and the
      state survives a reload.
- [ ] **Play/pause**, **next** and **previous** reach Spotify when it is running,
      otherwise Music. A toast names the player that received the command.
- [ ] With neither player running, a playback command starts Music and works
      after the short launch delay.
- [ ] **Sleep display** turns the display off without shutting down the Mac.
      Tap a key or the trackpad to wake it.
- [ ] Controls are disabled or faded while the phone is offline, and work again
      after reconnecting.
- [ ] Invalid volume payloads (`value: 900`, `value: -1`, `value: "50"`) return
      `400` from `/api/controls`.
- [ ] Media controls return a useful error if Automation is denied.

### 6.1 Close all apps & lock

- [ ] The red power button in the top-right is visible in portrait and
      landscape without pushing other header actions off-screen.
- [ ] Tapping it opens **Close all apps and lock?** with a warning about unsaved
      work. **Cancel** closes the dialog and changes nothing.
- [ ] Save all work first. With two or three harmless apps open (Calculator,
      TextEdit, Preview), confirm **Close & lock**.
- [ ] Each app is asked to quit. Finder stays open. Apps without unsaved work
      close within a second or two.
- [ ] The Mac's screen locks. If the phone shows “could not be locked”, check
      the troubleshooting section in `README.md` and try again.
- [ ] A `data/logs/macdock.out.log` line reports the close-all count and the
      lock method (`login-framework`, `shortcuts` or `keyboard`).
- [ ] If an app had unsaved changes, it may still be open with a save dialog
      after you unlock. Confirm nothing was force-quit and no data was lost.
- [ ] From the phone, tap the power button again while the Mac is already
      locked: it should still report success and not hang.
- [ ] Run the action with no apps open: it locks without errors.
- [ ] Tap **Cancel** while the request is in flight (if you can) and confirm the
      button re-enables after the response.
- [ ] Trigger the action twice quickly. The second request gets a busy response
      instead of starting a second pass.
- [ ] While offline, the power button returns a network error rather than
      closing apps.
- [ ] Inspect `/api/controls` with `{"action":"closealllock"}` and a valid token
      only after saving everything: it is destructive and does not ask the
      phone-side confirmation again.
- [ ] Finder is excluded, menu-bar-only (accessory) apps are left running, and
      `node`/MacDock itself keeps running.

## 7. Reconnect and heartbeat

- [ ] With the dock open and online, stop the server (`Ctrl+C`). Within a few
      seconds the status pill changes to offline, an offline banner appears with
      **Retry now**, and the controls fade.
- [ ] While offline, **Retry now** attempts an immediate reconnect.
- [ ] Start the server again. Without touching the phone, the app reconnects
      (backoff is up to 15 seconds) and the green **Live** pill returns.
- [ ] Lock the phone for a minute, then unlock it while the page is open. The
      app reconnects immediately rather than waiting for the next backoff.
- [ ] Toggle Wi-Fi off and on. The offline banner appears, then the app
      reconnects when the network returns.
- [ ] Leave the page open for several minutes. The WebSocket stays connected
      (server heartbeat is every 15 seconds) and running indicators stay fresh.
- [ ] In the server terminal, a killed WebSocket is cleaned up; no unhandled
      rejection or crash appears.

## 8. Mac restart and launchd

- [ ] `DRY_RUN=1 bash scripts/install-agent.sh` prints a valid plist and does not
      install it.
- [ ] `npm run agent:install` reports that the agent is running.
- [ ] `tail -n 80 data/logs/macdock.out.log` shows the address, token and QR
      block.
- [ ] The phone can connect after installing the agent (without `npm start`).
- [ ] Quit Terminal. MacDock keeps running under launchd.
- [ ] Log out and back in (or restart the Mac). Wait for the desktop, then open
      the home-screen dock. It reconnects without a terminal window being open.
- [ ] `npm run agent:uninstall` stops the agent and removes the plist. The
      server is no longer reachable.
- [ ] Run the installer again and confirm it works a second time (idempotent).
- [ ] Try installing while another process uses port 47823. The installer
      refuses with a clear message, or use `MACDOCK_PORT=47824`.
- [ ] `npm run agent:uninstall` alone keeps `data/`; `--purge` removes it.

## 9. Phone layout and orientation

Use Safari on iPhone (or the in-app browser) and test both orientations.

### Portrait (e.g. 390×844)

- [ ] No horizontal scrolling or clipped buttons; the status pill, theme, Edit
      and + all fit.
- [ ] Four app columns fit with readable names (up to two lines).
- [ ] The safe-area padding keeps content below the notch/Dynamic Island and
      above the home indicator.
- [ ] The bottom control bar is fully visible and all buttons are at least
      44×44 points.
- [ ] The Add apps sheet uses the full width, the search field stays above the
      keyboard, and the app list scrolls behind the keyboard.
- [ ] The action sheet and confirmation dialog fit without clipping.

### Landscape (e.g. 844×390)

- [ ] The top bar stays on one line; the compact icon+name tile layout is used.
- [ ] At least six columns are visible on a wider screen.
- [ ] The dock pages still scroll horizontally and the dots remain reachable.
- [ ] The controls bar fits and does not overlap the dock.
- [ ] The search sheet remains usable at reduced height.

### General phone checks

- [ ] Dark mode and light mode both have readable contrast. The theme choice
      persists after closing and reopening the home-screen app.
- [ ] Tapping a tile shows press feedback (scale/outline) and does not trigger
      the iOS text-selection or context menu.
- [ ] Long-press produces a short haptic (where supported) and opens the action
      sheet on release; the sheet does not immediately close.
- [ ] Scrolling or swiping a page does not accidentally launch an app.
- [ ] With Reduce Motion enabled, animations are effectively disabled and the
      app remains usable.
- [ ] VoiceOver reads tile labels, including “, running”, and announces the
      status changes.
- [ ] The page works without internet access (Wi-Fi connected to the Mac, no
      external network), since all assets are local.

## 10. Add to Home Screen

- [ ] Pair on the phone, then open the dock page and use **Share → Add to Home
      Screen**.
- [ ] Launch the new home-screen icon. It opens the dock directly, without
      asking for a token.
- [ ] Close the app switcher and relaunch it. It still opens the dock.
- [ ] Restart the phone. It still opens the dock.
- [ ] If the dock page uses the `.local` name and fails after a router change,
      reopen the QR/IP link and re-add the icon from that page.
- [ ] Confirm a normal bookmark to `/` is not required for pairing.

## 11. Cleanup

- [ ] Stop the server or uninstall the agent.
- [ ] Remove test devices if desired: `rm data/devices.json`.
- [ ] Optionally reset the layout: `rm data/layout.json`.
- [ ] Delete the test home-screen icon if you do not want to keep it.

## Known limitations

- HTTP only; use a trusted local network.
- The Mac must be awake and reachable on the same network. MacDock cannot wake a
  sleeping Mac.
- Some apps ignore Apple Events quit requests or display their own save dialog.
- Apps with no `.icns`/PNG icon use a letter tile.
- mDNS (`.local`) depends on the router and phone; the IP fallback is there for
  networks that block Bonjour.
- iOS Home Screen web apps can have storage separate from Safari. MacDock uses
  the device URL so pairing still survives; a bookmark to the wrong page does
  not.
