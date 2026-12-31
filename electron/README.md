# Electron desktop runtime

This directory contains the JumpServer desktop runtime.

Desktop connections first check anonymous
`GET /api/v1/settings/client/compatibility/` in the main process. Both
`base(app.getVersion()) >= base(Core.MIN_CLIENT_VERSION)` and
`base(Core.VERSION) >= MIN_CORE_VERSION` determine compatibility, except that Core's exact
`dev` version skips the Core minimum check. The client's minimum lives in
`src/auth/compatibility.ts` and is currently `v5.2.0`. Core represents the whole
server release, including Koko, Chen and Kael. Developers decide whether a
contract change breaks old clients; reviewers check that decision. Compatible
releases leave the minimums unchanged. There is no component version matrix,
automatic updater or automated compatibility gate.

Release builds already run `scripts/set-version.js` to inject the complete
version into the Electron package. Core's development version defaults to
`v5.1.0`; Luna's package versions remain `5.1.0`. Compatibility API values and
client version labels use a single `v` prefix. Release builds still inject their
actual versions. Do not reuse an existing release number for new capabilities.
Client and Core minimum comparisons use only the validated base `X.Y.Z`,
ignoring prerelease and build suffixes on both versions. Thus `5.1.0-rc3`,
`5.1.0-beta8` and `5.1.0-lts+build.1` share the `5.1.0` baseline. A leading
`v` is accepted. Compatibility results retain the complete client and Core versions.

Login, saved-account restoration and site switching share the same preflight.
It uses the same Electron network adapter, proxy configuration and user-entered
site certificate trust as login. Requests remain anonymous and uncached, and
normal redirects follow the existing network policy. The final response must
contain valid compatibility JSON to pass the check. Incompatible versions,
missing endpoints, invalid responses, timeouts and TLS failures show the shared
confirmation dialog. Continuing skips the preflight for that connection,
including restoration retries; cancellation leaves the active session unchanged.
Confirmation is bound to the site, account and current connection generation.
A new connection, main-process cancellation or session activation expires it.
Authentication and profile validation still precede session activation. Checks
never fall back to the legacy version array.
After activation, restoration of the same active site and account reuses its
compatibility decision while still refreshing credentials and validating the
profile. A new login, site/account switch, logout or client restart requires
a new check.

Core owns login validity: its fixed deadline and revocation are checked on API
requests and refreshes. Activity and refresh never extend that deadline. Daily
token cleanup reclaims records and does not determine login validity. Connection
tokens follow their own expiry and permissions.

The main process reads `GET /api/v1/authentication/client-login-session/status/`
for the active account every 30 seconds, including while hidden or unfocused.
Successful token refresh replaces the pending status read. Inactive saved accounts
are checked when selected, while their absolute login deadlines continue to run.
Network errors do not invalidate a login. Confirmed expiry shows a persistent
reason and a background system notification when supported.

`idle_lock_time` controls screen locking, in minutes (0 disables automatic locking).
The main process samples system keyboard/mouse idle time every second without
reporting each action. At timeout or manual lock it shields the windows immediately
and sends one `POST .../client-login-session/lock/` to record the server lock.
Offline locks remain shielded and pending requests retry on the status interval;
unlock waits for server synchronization. Only the active site/account has an idle timer; switching accounts
starts a fresh interval and never unlocks an already locked account. Input in
external applications counts as system activity, but those applications are not
protected by the client lock. Suspending locks the active protected account.

New logins open normally. Restoring an already locked login preserves its lock.
Idle timeout locks even when no lock password has been configured. The main page
and its managed asset windows are shielded without disconnecting transports;
only the main page can unlock. `GET .../client-login-session/unlock/` reports whether the current
account has a password and its site-specific web settings URL. `POST` to that
same endpoint verifies `{password}` for the bearer account, with five attempts
per minute, and clears `ClientLoginSession.is_locked` only after verification.
Business API requests are denied with `403 client_locked` while locked; status,
lock/unlock/revoke and read-only identity bootstrap remain available. Refresh
preserves the lock. The main process releases the shield after server success;
renderer events cannot clear it.
Passwords are never persisted by the client. Locked native website views remain
hidden even when tabs or asynchronous callbacks request visibility.

Lina Personal settings → User authentication has separate Client credentials
and File encryption tabs for the client lock password and existing file password.
`GET/PATCH /api/v1/users/profile/client-credentials/` accepts only a web session;
PATCH follows the existing sensitive-operation confirmation policy. The client
password is a Django password hash; the file password retains its encrypted
storage and existing file encryption/decryption behavior. Empty fields preserve
existing values. Links include the expected user ID so a browser signed into a
different account cannot silently configure the wrong account.

Access tokens last at most one hour, capped by the login deadline. Requests refresh
them when at most 60 seconds remain (or 10% for shorter tokens). Concurrent refreshes
are shared. Refresh never extends the login or unlocks the client.

Run `pnpm test:electron`, `pnpm test:web`, `pnpm lint:check` and `pnpm typecheck`.
For desktop review, use local test servers and release-versioned test builds:
check both minimum boundaries, each single failure and both failures, an old Core
returning 404, continuing or cancelling a failed check, and restoration retries.
Keep A connected while B awaits confirmation, then rapidly switch B/C and verify
only the latest confirmation can activate. These checks must not access production accounts.

Run the current development shell with:

```sh
pnpm electron:dev
```

Desktop development and packaging require Go 1.25 or newer to build the bundled `jms-ssh` helper.
On macOS, development builds ad-hoc sign the helper; release builds use `CSC_NAME` and verify the packaged helper before completing.

Windows signing hooks run only in GitHub Actions (`GITHUB_ACTIONS=true`); local builds
always use `off`, even when signing credentials or `WINDOWS_SIGN_MODE` are set. The
release Action defaults to `optional` and also supports `required` and `off` through
`WINDOWS_SIGN_MODE`. Signing helpers live in `scripts/windows-sign.ts` and use
`SIGNPANEL_URL` (an HTTPS origin) and `SIGNPANEL_API_TOKEN` through `scripts/sign-ci.ps1`.
Optional mode warns on the first signing failure, keeps the original file, and
skips subsequent signing attempts so packaging and publishing can continue. Required
mode stops the build on missing credentials, signing failures, or invalid signatures.
Off mode skips all Windows signing. Signed files replace their originals only after
download integrity and Authenticode verification succeed.

Forge signs only the project executables `JumpServer.exe`, `resources/bin/jms-ssh.exe`,
and the optional `resources/face-engine/facelive-worker.exe` before making installers.
NSIS signs only its generated uninstaller and setup executable; WiX MSI signing follows
filename normalization. Bundled third-party binaries, including Electron runtime DLLs,
plugins, NSIS `elevate.exe`, and all `node_modules` files, are excluded from signing.
When SignPanel is not configured, signing in Actions still supports
`WINDOWS_CERTIFICATE_FILE` (and `WINDOWS_CERTIFICATE_PASSWORD`) or
`WINDOWS_SIGN_WITH_PARAMS` under the same mode policy.

The client release Action maps the existing SignPanel secrets (the URL may also be a
repository variable). Manual builds expose `windows_sign_mode`; tag builds use the
`WINDOWS_SIGN_MODE` repository variable or default to `optional`. Installer signatures
are checked before upload; only `required` treats signature failures as fatal. Release
checksums are generated from the final artifacts.

The native face engine has its own uv-managed Python sidecar. For local engine
checks, prepare it once and open `/face` in the development renderer:

```sh
pnpm face:setup
pnpm electron:dev
```

Face registration, authentication, and presence monitoring stay local to the
desktop process. Monitoring performs its liveness challenge once during
initialization and then switches to presence-only checks.

The launcher allocates independent Nuxt and HMR ports, starts the renderer, and
then opens Electron through Electron Forge. TypeScript sources live under `src/`
by domain (`desktop`, `auth`, `apps`, `replay`, `web-proxy`). Vite compiles the
`bootstrap.ts` and `preload.ts` entries. The preload keeps context isolation and
the Chromium sandbox enabled. It exposes a deliberately narrow desktop bridge to
the UI.

Currently migrated:

- OAuth, encrypted token persistence, API session bootstrap, and organization switching;
- native windows, menus, tray, single-instance behavior, and protocol registration;
- settings storage, scoped filesystem access, dialogs, clipboard, and safe external links;
- Koko terminal/Kubernetes/SFTP, Lion RDP, Chen database, and secondary asset windows;
- local shell PTY sessions powered by `node-pty`;
- isolated Web Proxy views, one-time encrypted credential autofill, and Koko recording upload;
- scoped offline recording import, decompression, and local replay URLs;
- platform application plugins, external native-client launch, and system font enumeration;
- replay-to-MP4 conversion through the Node replay pipeline and optional FFmpeg plugin.
- native face registration, authentication, liveness challenges, and presence monitoring through an isolated Python sidecar.

Remaining release work:

- cross-platform CI builds for macOS, Windows, and Linux;
- code signing/notarization and updater channel wiring.

Create a local unpacked production app with `pnpm electron:package:dir`, or build platform artifacts
with `pnpm electron:build`. Packaging uses Electron Forge makers: DMG on macOS, NSIS/WiX on
Windows, and DEB/RPM on Linux. Linux no longer produces AppImage.

Packaged clients register only `jms2://` and use `jms2://auth/callback` for OAuth.
`jms://` belongs to the legacy client. The server's OAuth application must allow
the new callback URI; clients do not fall back to the legacy scheme.
Development uses `http://127.0.0.1:14876/auth/callback`. An occupied callback port
fails the login instead of handing its result to another installed client.
Unpackaged macOS builds do not register Electron.app as a protocol handler.

Windows Squirrel install/update registers `jms2` and uninstall removes this
client's registration. MSI and unpacked builds register when the app is first
started. Protocol launches use the initial arguments when the app is closed and
single-instance forwarding when it is running. Run `pnpm test:electron` for
simulated Windows lifecycle checks. On Windows, also verify both launch states
from an install path containing spaces, the OAuth callback and an asset link,
and that installing/updating the new client does not change the legacy `jms`
handler. Native installer/registry behavior needs a Windows host.

The server generates `jms2://` asset links for the web "open with application" action. Asset links carry a connection token and launch through the main process
without requiring a desktop login. Local protocol preferences take precedence;
missing preferences use the platform defaults (Terminal for macOS/Linux SSH,
bundled PuTTY for Windows SSH, and Microsoft Remote Desktop for Windows RDP).
Launch failures display a native error dialog, including when no client window is open.

Keep new renderer code runtime-neutral. Add native behavior to the preload/main
bridge rather than enabling Node.js integration or importing Electron from Vue
components.

## Single-site private access for macOS (preview)

This optional desktop integration uses the normal browser login with PKCE and
the site's MFA policy. For an enabled site, enter the public HTTPS sign-in
address. Compatibility, OAuth and lease requests go to the public origin.
The workspace, API and native launchers use the private service address.
The web build and unconfigured sites keep their usual connection behavior.

* Run `./jmsctl.sh private-access setup GROUP_UUID` in the matching EE installer.
  Verify the private IP, UDP endpoint and gateway public key independently.
  Both HTTPS origins need valid certificates trusted by the client and browser.
* To include first-login setup in the macOS app, set `JMS_PRIVATE_ACCESS_BUNDLE`
  to a directory containing the matching Go binary `private-access-helper`
  and `install-macos.sh` from the client repository. Use the normal Apple
  signing identity and build with `pnpm electron:package:dir`. Enrollment
  requires an intact app seal, matching Apple team IDs, a hardened helper
  and resources that are not writable by group or others. Unsigned previews
  can still use administrator-provisioned profiles. The authorized user can confirm the site's
  public profile after OAuth and approve installation in macOS. Selecting
  direct UDP scopes the outer tunnel socket to the physical network interface.
* For manual provisioning, distribute only the exported public profile
  `jumpgate/private-access/client.json` (legacy directory `jumpwaf`) and the matching helper installer.
  Restart after installing. The helper uses the root-owned profile in
  `/Library/Application Support/JumpServer/private-access.json`. For a
  self-signed test site the administrator can include the exact public server
  leaf in `ca_pem`. This only supplements issuer trust for the two configured
  HTTPS origins. Discovery cannot install a trust anchor. The system browser
  has an independent trust store.
* The helper owns one host route to the service VIP. Other applications on
  the Mac can use that route while it is active. Their traffic still needs
  ordinary JumpServer authentication and permissions. No default route or
  system proxy is installed. Avoid reusing the same address on a local network.
  The private Electron API session connects directly. The public session
  retains the system proxy policy.
* One private account can be active. Lease loss, manual or idle lock,
  account switch, logout and exit close the route. Sign in again to reconnect.
  Private OAuth credentials stay in memory. The helper receives a leased
  address and a short TTL over stdin. It keeps its WireGuard key locally.
* The public guide uses `jms2://open?site=https%3A%2F%2Fgateway.example.org`.
  Only an HTTPS origin can prefill the idle login screen. Certificate
  checks and sign-in start on user confirmation. Existing sessions and
  ongoing browser logins stay in place. Plain `jms2://open` and unsupported
  parameters only bring the main window to the front.
* The saved account retains its private service origin. On subsequent
  sign-ins, the installed profile maps that exact origin back to the public
  issuer. The two addresses share an account name. A link cannot define
  another alias.
* Community sessions hide the private settings, tray entry and latency
  indicator. The main process also checks the active private session and
  Core's edition and license flags before serving management requests.
  A provisioned Mac can still repair or remove its helper from the signed-out
  login screen. The preview package uses the site's download page for repairs.
* The desktop status bar shows private latency while the private workspace
  is visible. Click it or select Private Access from the right-hand macOS
  tray icon to open Settings → Network & connections → Private Access.
  The panel shows the gateway, tunnel address, remaining lease and a
  one-minute history of latency and throughput. The helper reports only
  handshake time and byte counters. Older helpers omit these readings.
  Status and diagnostic requests cannot extend a lease.

  The value is the median time to response headers for three uncached HTTPS
  requests to `/web/health/` on the configured private gateway. It includes
  HTTP and transport overhead. The footer refreshes every 30 seconds. The
  open panel polls every two seconds and shares a three-second probe
  cache with the footer. Measurements have
  a combined 2.5 second deadline and never renew or revoke the lease.
* Startup connection is opt-in per site and still requires browser sign-in.
  Automatic retries cover network errors and temporary server failures during
  renewal, only while the current lease remains valid. An access denial,
  disconnect or lock stops retries. The physical-interface switch applies to
  the outer UDP transport on the next connection. It leaves system proxy
  settings and the single VIP route unchanged.
* Choose Disconnect in Private Access to sign out of
  the private site. Closing a window keeps the desktop client running.
  After disconnecting, reopen Private Access and choose Remove Private Access
  to remove the managed helper, site profile and sudoers entry. This requires
  administrator approval and a matching helper with the `uninstall` command.
  To remove the app, quit and move it to Trash. If already deleted, an
  administrator can use
  `sudo /Library/PrivilegedHelperTools/org.jumpserver.private-access uninstall`.
  Other accounts, recordings and VPNs are preserved. Reinstall the client and
  enroll again, or reinstall the site-specific preview package before login.
* Test a private login with `pnpm test:electron` and the installer's isolated
  network tests. On a provisioned Mac, also check browser callback handling,
  lease renewal, SSH/SFTP to the private KoKo endpoint, sleep/wake, route
  removal after lock, and reconnection. Verify the KoKo web proxy, database
  and VNC endpoints against the VIP. RDP files must point to the private
  endpoint before signing. The client rejects an external target and preserves
  the file so that the signature stays valid.
