# Metal lighting comparison

Run from the repository root on a ray-tracing Mac with Swift, FFmpeg (libx264) and the project dependencies installed. Keep the frozen source separate from the working tree. To reconstruct it **only if absent**:

```sh
mkdir -p .verify
mkdir .verify/lighting-baseline && git archive 3c5cca06f53e1921ef98f7061943b059a7c0c583 src modules/pixel-light scripts/pixel-light tsconfig.json | tar -x -C .verify/lighting-baseline
```

```sh
wwv run --class test -- node scripts/pixel-light/reel/build.mjs --baseline-only
wwv run --class test -- node scripts/pixel-light/reel/build.mjs
```

The second command includes the first. It writes `.verify/lighting-reel/lighting.mp4` (silent, 42 seconds, 30 fps) and a paired PNG one second into each shot. Each capture cache is keyed by its bundled art, Swift sources and shared scene generator. Remove a side's cache directory to force recapture after a toolchain change.

The left side uses the frozen art and full production effects, **not** the legacy atmosphere-off still appended by the old capture program. The right side uses current GPU art and the current Metal pipeline. Both use the same card crop, pet seeds, clocks, events, weather and room settings. Nearest-neighbor scaling displays the 146×90 and 292×180 captures at equal size without grading or interpolation.

## Regression checks

```sh
wwv run --class test -- node scripts/pixel-light/reel/check.mjs --video
wwv run --class test -- node scripts/pixel-light/reel/parity.mjs
```

The first command checks all 15 diagnostic passes, still rendering across quality tiers, isolated mist and shaft contributions, and accessory and background emission. Omit `--video` to skip encoding `.verify/lighting-reel/diagnostics.mp4`.

The second requires Playwright Chromium. It compares the first frames of candle, shafts, cottage and aurora against the current Metal capture, with fixed clocks and identical input maps. The mean absolute RGB error must stay below 2 levels and the 95th percentile below 8 levels out of 255, before video compression. It exercises both floating-point and packed WebGL transport.

Append `--vulkan` to build the Android ARM64 renderer and compare the same scenes using its SPIR-V and production pipeline bindings on the Android emulator's SwiftShader driver. This requires `ANDROID_HOME` with the macOS emulator, CMake 3.22.1 and NDK 27.1.12297006 (or set `ANDROID_NDK_HOME`). Readback is offscreen before presentation; verify the actual app, device performance and swapchain separately.
