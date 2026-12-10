# AIA — a home robot you can help build

AIA is a maker project exploring a friendly virtual assistant in a moving, 3D-printed body: a robot that can talk with you, turn toward you, support household routines and connect to services you choose.

**This is a development release, not a finished autonomous home robot.** The voice assistant has been tested separately. The current wheeled-biped body is a CAD prototype; balance and navigation have not been demonstrated on a complete physical build. This v15 concept has no arms or grippers. The animation is a concept demonstration, not footage of validated autonomy.

The aim is simple: make the design inspectable, keep the printable parts free, document the build honestly, and improve it with reproducible measurements.

## Start here

- [Download the 49 free v15 STL files](https://www.patreon.com/file?h=177842380&m=801139251). This is the current wheeled-biped concept. The earlier 85-file design is a different body revision; do not mix their parts.
- [Watch the animated project presentation on MakerWorld](https://makerworld.com/community/post/1963518).
- Run the central service locally in mock mode using the steps below. It needs no AI key, account login, microphone, camera or robot.
- Read the [capability and build status](docs/BUILD-STATUS.md) before choosing components or promising a feature.
- Read the [hardware plan](docs/HARDWARE.md) and [software setup guide](docs/SETUP.md).
- Optional: [support AIA's construction for US$3 per month](https://www.patreon.com/17259113/join). Support does not unlock the STL files; they remain free. The link leads to the creator's plan and its current terms.

## What the project is working toward

Imagine asking AIA to remind you about a routine, explain something while you work, check the printer's progress, play a song, or come closer so you can continue a conversation. The assistant services and the mobile body are separate parts of that goal.

| Area | What exists | What still needs proof |
| --- | --- | --- |
| Conversation | Streaming voice/text service, profile and memory logic | A redistributable head implementation and reliable end-to-end voice timing/capture on each target build |
| Face and expression | The project's C13 face was tested separately on the head and Pi | Redistribution rights for the model/raster assets; they are not in this repository |
| Routines | Timers, reminders, readings and profile-scoped scheduling in the service | Complete household acceptance and configuration by each builder |
| E-mail | Gmail/Outlook authorization and read-only message integration code | Your own provider application and account consent; no creator accounts are included |
| Printer | Bambu cloud/relay monitoring and notification code | Your printer, authorization and firmware compatibility; no printing command is promised |
| Music | Search/play/pause relay and Pi session contracts | A compatible paired player; Pi music playback remains experimental |
| Mobile body | v15 CAD, 49 STL files, geometric clearance studies | Motor/servo calibration, supported bench tests, active balance, braking and floor navigation |
| Home assistance | Extension points for household services | Device-specific integration and mobile home-use demonstrations remain future work |

No face recognition, continuous home surveillance, reliable object delivery, mapping or autonomous room-to-room movement is claimed by this release.

## Local software demo

Use Node.js 24.13.1 or a compatible 24.x version, then:

```sh
cd central
npm ci
npm test
npm run configure
npm start
```

In a second terminal, from `central`:

```sh
npm run demo -- "Olá, AIA!"
```

The default provider is a deterministic mock. It proves that the local service and authenticated text route work; it is not a real AI conversation. Configuration is created locally in a private `.env` file and never overwrites an existing one. The default service listens only on `127.0.0.1:8787`. Stop it with Ctrl+C.

Real speech, AI services and connected accounts require your own credentials and may incur provider charges. See [setup](docs/SETUP.md); no live deployment or token from the creator is included.

## What is in this repository

| Directory | Contents | Release status |
| --- | --- | --- |
| `central/` | Conversation server, state storage, integrations, scheduling, transport and maintenance UI source | Self-contained local mock service; tested offline |
| `raspberry/` | Central adapter and selected display, audio and Bluetooth service references | Partial integration source, not an installable replica of the current Pi image |
| `firmware/README.md` | Head distribution status and next steps | No head firmware, wake-engine code, model or binary is distributed |
| `docs/` | Status, architecture, configuration, hardware and source provenance | English public documentation |
| `tools/` | Publication allowlist and secret-pattern audit | Local checks; no upload or publishing |

The separate historical head used a GC9A01A round display; the v15 mechanical concept uses an ST7789 1.69-inch display. Head firmware is not distributed in this release pending redistribution-rights review and a suitably licensed wake/display implementation. There is no head sketch or flash image to install from this repository.

## Build with evidence

Start with the lower-leg fork, actual motor and wheel hub. Check the fit before printing the complete body. Then test restrained motors, servos and sensors independently before attempting balance on the floor. Share measurements, photos and short build videos with the revision, component variant and test conditions.

The v15 CAD pose is approximately 227.9 × 158.0 × 354.1 mm. Its 141 sampled leg poses are geometric clearance checks, not proof of stability, torque, durability or safe navigation. Printed results vary with material, orientation, tolerances and the actual hardware lot.

## Privacy and publishing

Do not commit Wi-Fi passwords, API keys, OAuth tokens, account databases, microphone recordings or flash dumps. Profiles in this prototype separate context; speaking a name is **not strong authentication**. See [privacy and security](docs/PRIVACY-AND-SECURITY.md).

The original runtime's dialogue is primarily Brazilian Portuguese, including AIA's northeastern-Brazilian personality. Public documentation is in English. Translation of the full UI is a future contribution, not a completed feature.

## License and contributions

The original AIA code is available under [PolyForm Noncommercial 1.0.0](LICENSE), with the [required copyright notice](NOTICE). You can use it for a personal, noncommercial home build, study it and make noncommercial changes. The standard license also covers other permitted noncommercial purposes and specifies the terms for sharing copies and modifications. **No commercial license is granted by this release.** Read the full license for its scope and conditions.

This is publicly available noncommercial source, not an open-source release. [LICENSE-STATUS.md](LICENSE-STATUS.md) explains the boundary between original code and third-party material. Dependencies retain their own licenses. The mechanical STLs keep their separate existing noncommercial terms; this software license does not replace the STL license or grant rights to omitted artwork, wake assets, voices or brands.

Useful first contributions include a fully redistributable face, a documented wake-engine replacement, reproducible board/display configurations, a clean Pi installer and measured bench tests. Do not submit account data or unverified claims of autonomous movement.

