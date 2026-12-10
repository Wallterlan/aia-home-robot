# Hardware plan

This is a planning list, not a shopping confirmation or an assertion that every component has been purchased. Verify variants and actual dimensions before ordering or printing. Quantities marked provisional must be reconciled with the final assembly and electrical design.

## Current wheeled-biped v15 concept

| Part or subsystem | Planned specification | Status / builder check |
| --- | --- | --- |
| Printed structure | 49 STL files, dimensions in millimetres | CAD prototype; print one fork and fit it first |
| Drive motors | 2 × JGB37-520 gearmotor with encoder; nominal 12 V, 178 rpm variant | Verify gearbox, shaft, encoder pinout, peak/stall current and connector |
| Wheels | 2 × nominal 65 × 27 mm | Verify hub/shaft retention and traction |
| Leg actuators | 4 × MG996R in the two articulated legs | Verify authentic variant, horn geometry, torque, peak current and travel |
| Neck mechanism | Head rotation/tilt studied in the CAD | Final actuator selection, count, range and calibration require confirmation; this v15 has no arms or grippers |
| Motor drivers | BTS7960-based driver plan | Two drive channels; validate module ratings, thermal behavior and braking |
| Head processor | ESP32-S3 reference | Board variant, PSRAM/flash and wiring must match the selected firmware |
| New head display | ST7789, 1.69-inch design envelope | CAD selection; firmware port pending |
| Current voice-head reference display | GC9A01A round LCD | Different from the new mechanical concept |
| Local control | Pico W / MiniPlan control concepts from earlier work | Final control ownership and balance firmware are not qualified here |
| Experimental vision computer | Reused Snapdragon Galaxy S20 FE mainboard and cameras | Experiment; power, boot, camera access, cooling and software integration need proof |
| Distance sensing | VL53L0X time-of-flight sensors; six in the v15 CAD ray study | Check actual board sizes, I2C addressing, crosstalk and optical windows |
| Battery concept | 3S2P, six 18650 cells | Capacity, matched cells, protection, wiring, current and charging design pending |
| Power distribution | Separate motor/servo/logic supplies and suitable regulators | Final voltage/current/transient design not supplied by this repository |
| Fasteners, bearings, hubs and wiring | Revision-specific mechanical hardware | Check the assembly files and real dimensions; no universal bolt-length promise |

The v15 presentation pose measures approximately 227.9 mm wide × 158.0 mm deep × 354.1 mm high, with nominal 190 mm track width and 65 mm leg links. Dimensions depend on pose.

The campaign's current combined 14-plate A1 mini layout is estimated at **818.8 g of PLA and 37 h 11 min**. The right lower fork alone is estimated at about 58 g and 2 h 30 min. These are slicer estimates, not measured print results, a purchase total or guaranteed printing time. The source's earlier layout with one part per project (49 separate projects) has a different estimate: about 844 g and 42 h 45 min. Use the numbers for the layout you actually slice; do not add these alternatives together.

## Raspberry Pi alternative

A Raspberry Pi 5 with a supported camera and appropriate distance sensors is a more conventional development route to evaluate alongside the reused-phone experiment. It is **not yet a validated drop-in configuration for this body**. An ultrasonic sensor (“sonar”) is an alternative/additional sensing option; the current v15 geometry uses optical time-of-flight modules. Do not treat them as interchangeable without checking mounting, beam shape, interference and software.

The project has previously used a Raspberry Pi 3 B+ for a separate display/audio assistant. That proves neither Pi 5 robot navigation nor the Galaxy board's integration. Each route needs its own compute, cooling and power budget.

## Before floor tests

Confirm component fit, electrical protection, wheel retention, encoder feedback, actuator limits and a way to stop motion. Begin with the chassis supported and wheels clear. Active balance and reliable stopping are prerequisites for an articulated two-wheel body; neither is supplied by the assistant server. Test away from stairs, pets and people until physical behavior is measured.

