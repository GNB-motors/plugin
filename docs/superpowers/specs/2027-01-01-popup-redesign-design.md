# Popup redesign, guided tabs, logs on request

Why: a truck owner opens the popup to learn one thing: is everything sending data, and if not, what do I press. Simple, but with enough facts. Approved by the owner 2027-01-01.

## PR 1 (issue #61): screens, tabs, notifications
1. **Home.** Hero with the truck-on-road SVG. All good: "Everything is sending data", "N trucks from M accounts", "newest data X ago". Otherwise grey hero "1 account needs you". Never claim all good while loading, on a failed status call, or with zero accounts (each has its own state).
2. **One flat list** across FleetEdge, iALERT, WheelsEye: provider mark, name, "N trucks · data X ago", tick. Broken accounts first, pink row, one **Fix** button which starts that provider's existing reconnect.
3. **Account screen** on row tap: trucks, portal, last data, next check, sign-in days left (only where the backend gives an expiry), Check now, Rename, Disconnect. Show only fields and actions that exist for that provider today; never invent a value.
4. **Connect an account**: provider picker with "What happens next". All existing flows stay: FleetEdge tab picker, optional host permission request (must stay inside the click), WheelsEye consent, confirm dialogs, login.
5. Header menu: sign out, reset, and Activity log (until PR 2). Audit tasks in one line.
6. **Guide card** on a sign-in tab GNB opened: 3 steps, "Don't press Sign out", Cancel. On success: truck count, 5 s countdown, tab closes. Buttons: **Back to GNB** (close now) and **Keep open**.
   - iALERT and WheelsEye: only close the tab. Never clear portal data on close.
   - FleetEdge: end of countdown keeps today's clear-session-and-close. No Keep open there, because an open portal page would renew the login under us.
   - Auto-close ONLY tabs GNB opened for connecting. A portal tab the user opened themselves is never closed and gets no countdown.
7. **Chrome notification** when any provider's account drops, once per drop, buttons Reconnect / Later. Baseline on first status after install or login: no burst for accounts already broken.

## PR 2 (issue #62): logs
1. Logs move from chrome.storage.local to IndexedDB: 14 days, capped, redacted before writing (no passwords, tokens, cookies, phone, email). Old storage key deleted on update.
2. No log screen. **Get help** screen: what gets shared, "Share with GNB for 24 hours", time left, Stop sharing.
3. While sharing: send stored logs once, then new ones, through the existing telemetry ingest endpoint. Nothing extra leaves the browser when sharing is off. Stops by itself at 24 h, on sign out and on reset.
4. privacy.html and CWS_SUBMISSION.md say exactly this.

## Limits
No new chrome permission, no remote code, no name change, existing tests stay. React text only, no innerHTML with data. Keyboard focus, aria labels, reduced motion, dark theme kept.

## Changes after the plan review (these win over the text above)
- Tabs GNB opens go through one helper that saves the tab id in `chrome.storage.session`. The service worker decides if a tab is ours; if unsure, it is not ours.
- FleetEdge keeps today's behaviour: the shared sign-in is cleared and all FleetEdge tabs close, since none of them would still be signed in. Cancel/Keep open never skip that clear.
- Truck count on the success card only when the link reply has one (FleetEdge). Others show the account name or just "Connected".
- No guide card on the separate Tata sign-in host (no content script there, and we add no host).
- iALERT and WheelsEye status is polled in the background too, only if that provider has accounts. Baseline and already-notified sets live in `chrome.storage.local`.
- Notification "Reconnect" starts the same flow as the popup for that provider. It never wipes portal data without the user's click.
- Next check, sign-in days left: FleetEdge only. Nobody else sends them. Drop reason: `lastErrorMessage` if present, else "Signed out of <portal>".
- Logs: telemetry already sends redacted warnings and errors; privacy text must say so. Sharing adds the full log. A rejected oversize batch is dropped, never retried forever.
