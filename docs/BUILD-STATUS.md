# Build status — 10 December 2026

This public snapshot deliberately separates the functional assistant from the experimental wheeled body.

## Software provenance

- Central: the `aia-avisos-nao-bloqueantes-v17` source. That tree already includes the earlier Pi/music v28 transport and the head's ready-ACK protocol. Do not read the central's internal `independent-v14` label as a later public version number.
- Head: not distributed. Separate voice-head tests are historical project evidence, not a public firmware package. Head source, integration code and wake/display dependencies remain outside this release pending rights review or a suitably licensed replacement.
- Pi: a sanitized v27 central-adapter reference and selected service modules. Later music experiments are not represented as a proven public player release.
- Mechanics: wheeled-biped v15, 49 STL files. The old 85-STL wheeled-body design belongs to another revision.

The machine-readable [source provenance](SOURCE-PROVENANCE.json) records each copied source path and its original hash. Private source configuration, production state and deployment reports were not copied.

## Validation performed for this public snapshot

The publication report records the tests actually rerun. The central has a local mock setup and authenticated request tests, plus the existing 31 notice-delivery scenarios with synthetic TTS and transcripts. These are software checks, not proof that a motor, microphone, home appliance or particular browser works.

No ESP32 firmware is distributed, compiled or flashed in this public-preparation task. The Raspberry sources were not installed on any device. No account, cloud service, microphone, camera, printer or robot was contacted.

## Known limits

- Voice response delay and capture consistency still need improvement. Do not describe the assistant as instant or fully reliable.
- Raspberry music integration still needs a compatible player, current browser authorization and physical playback tests. A successful command request is not proof of sound from the selected speaker.
- All head firmware and third-party wake/display assets are absent. The original Pi 3D renderer is also absent.
- The new mechanical display differs from the installed head display; a display port is required.
- The body has no public, tested balance/navigation stack in this repository. The independent central explicitly disables physical-body control.
- No sensors are enabled by running the local mock demo. The home-routine goal does not imply hidden or continuous monitoring.

## Next demonstrable milestones

1. Keep original code under the selected noncommercial license and resolve separate artwork/wake redistribution rights before adding a head implementation.
2. Verify the motor, hub, servo horn, display and camera-board dimensions against the actual parts.
3. Print and measure the first fork and mounting fixtures; record deflection and fit.
4. Prove motor direction, encoder feedback, current limits and servo ranges while supported.
5. Develop a suitably licensed head implementation, port the display and assemble a repeatable public software configuration.
6. Validate braking and balance before adding navigation, obstacle handling or home tasks.
7. Film physical demonstrations and publish raw measurements alongside the CAD animations.

