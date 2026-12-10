# Software setup

## Central: start without accounts or hardware

Requirements: Node.js 24.13.1–24.x and npm. The source uses the Node SQLite API. The lockfile pins the JavaScript dependency tree.

From `central`, run `npm ci`, `npm test`, `npm run configure`, then `npm start`. In another terminal in the same directory run `npm run demo -- "Olá, AIA!"`.

`configure` writes a new `.env` with two distinct random credentials and a private data directory. Existing configuration is never overwritten. `.env` and `data/` are ignored by Git, but you must also exclude them from manually created ZIP files and screenshots.

The head-compatible text route uses `POST /v1/text`, `Content-Type: text/plain` and a bearer device token. The public health route is `GET /health`; it returns only health, not account or profile data. The included demo sends no microphone audio and does not play a speaker.

Do not expose the demo port directly to the internet. For a real deployment, use your own HTTPS endpoint, persistent private storage and per-service credentials. Keep certificate and hostname verification enabled.

## Real AI and voice

After the mock demo works, configure your own AI provider credentials privately and set `C3_PROVIDER=openai`. The provider models and Marin voice remain the project's historical defaults; verify their availability and cost in your account before changing the provider from mock. The demo does not provision a cloud account, promise free AI usage or authorize another person's accounts.

Source modules handle profile confirmation, bounded audio transport, streamed playback and separate head/Pi contexts. The head-ready protocol, compact input and audio formats must match the device client. Do not replace them with an unrelated firmware snapshot.

## Gmail, Outlook, routines and Bambu

The maintenance-console source is in `central/src/admin-console.mjs`, with its web files in `central/web/maintenance*`. A deployed HTTPS central and a separate administration credential are required for that console's normal launch path.

Each builder must create/configure their own provider application and grant the requested account permissions. No OAuth token or creator profile is provided. E-mail integration is read-only. Printer support is monitoring/notifications; do not infer that model-generated text can start prints or issue arbitrary printer commands.

The Bambu cloud account path, relay credentials and notification preferences are optional private configuration. Do not activate a LAN observer and a cloud observer as duplicate owners of the same stream. Connection does not by itself prove that a completion notification has reached a speaker.

## Raspberry adapter: reference, not an installer

`raspberry/central-client.mjs` is the central-facing adapter. It depends on `ws`; install dependencies in that directory if integrating it into your own application. Set `AIA_CENTRAL_ORIGIN` to your own exact HTTPS origin, and `AIA_CENTRAL_CLIENT_FILE` to a private JSON file based on `central-client.example.json`. Restrict that file to the owning user (`0600`). The reader rejects public, oversized and symlinked credential files.

Use a Pi credential distinct from the head's credential. The server also needs an explicit `AIA_RASPBERRY_PROFILE_ID`; a single account in storage is not automatic authorization to use it. Account tokens stay at the central service.

`services/` contains display, native audio and Bluetooth service references. They require the Linux desktop/compositor/audio environment assumed by their original application and are not automatic install scripts. Do not apply the display helper blindly to a different touch controller. No autostart unit is supplied in this public snapshot.

The original C13 renderer, complete menu application, music browser extension and paired music helper are not bundled here. The adapter's optional fixed music-helper location is relative to the user's home directory. A missing helper fails without pretending that playback succeeded. This package does not solve YouTube Music playback independently of an authorized, compatible player.

## ESP32-S3 head: not distributed

No head firmware is included in this release. See [the head distribution note](../firmware/README.md). A future public implementation needs confirmed redistribution rights or suitably licensed replacement wake/display components before a board-specific build and wiring guide can be published.

The central service and Raspberry reference are available independently. Their transport routes describe the server contract; they are not a complete head client or permission to redistribute omitted third-party code. No head compilation or flashing steps are supplied here.
