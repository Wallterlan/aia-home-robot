# Licensing scope

## Original AIA source code

The creator has chosen noncommercial use: people may build AIA at home, but this release does not grant them a commercial license. Original AIA source code in this repository is offered under the unmodified **PolyForm Noncommercial License 1.0.0** in [LICENSE](LICENSE). Preserve the required attribution in [NOTICE](NOTICE).

Personal home builds, study, experiments and hobby projects are covered when they meet the license's noncommercial conditions. The standard license also permits other noncommercial purposes and use by the organizations it expressly lists, including educational, charitable and government institutions. It therefore is not a home-use-only license. Copies and modifications must comply with its distribution and notice provisions.

This summary explains the selected standard license; it does not add or replace any of its terms. No MIT grant or separate commercial license is provided. Describe the project as publicly available noncommercial source, not open source.

## Separate material and dependencies

This licensing choice applies only to original AIA code and does not override any existing third-party copyright or license. Preserve third-party notices and use their applicable licenses. Runtime dependencies are installed through npm rather than copied into the public artifact. Their lockfile license metadata and upstream notices remain applicable: `ws` and `mqtt` are recorded as MIT; transitive dependencies have their own terms. The public TLS trust anchor is not a private key or a claim of ownership of that certificate.

Excluded pending provenance or redistribution permission:

- C13 base 3D model and derived face raster images (`AiaFaceAssets.h`).
- Alkove wake-engine static archive, model partition and SDK header.
- Synthetic diagnostic voice PCM embedded in `DiagnosticFixture.h`.
- Game ROMs, game covers and unrelated third-party media.

The linked mechanical STL package is a separate work. Its existing MakerWorld Standard Digital File License/noncommercial restrictions are not changed by this software release. Free download does not remove those conditions. This repository does not contain a new STL license, nor does it license omitted assets, provider voices or third-party brands.

## Standard license provenance

[Official license text, version 1.0.0](https://github.com/polyformproject/polyform-licenses/blob/1.0.0/PolyForm-Noncommercial-1.0.0.md) · [PolyForm project](https://polyformproject.org/licenses/noncommercial/1.0.0)

The LICENSE file reproduces that official text without alteration. The project attribution and scope are kept separately so the standard license itself remains unchanged.
