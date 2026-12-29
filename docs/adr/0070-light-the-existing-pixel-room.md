---
status: proposed
---

# Light the pixel room without changing its camera

## Context

The Home card and the locker share their pixel art, crop and touch coordinates with the scene player. The player advances deliberately stepped animations. Repainting that art at display refresh would multiply JavaScript work and changing its geometry would break alignment with previews, widgets and touches.

## Decision

Keep the player as the source of the 180 × 100 RGBA frame. For lit Home and locker cards, omit the canvas darkness and banded lamp overlay. Submit that unlit art, two consecutive material planes (visible and underlying), one byte of relief per pixel and an RGBA optics map together at the player cadence. Interleave the two material planes on upload. Shade the original 146 × 90 crop at (22, 8) on the display clock, at 292 × 180 on High. Sample artwork at integer texels and present with nearest-neighbor scaling. No camera or gameplay state moves to the GPU.

Use the same visible silhouette for direct shadows and diffuse transport. Encode support rather than an item ID so a new furnishing needs no shader branch. Transparent gaps preserve the surface underneath. Relief remains separate: a rug can make close contact with the floor without becoming a barrier to light across the room.

| Material byte | Surface                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 0             | Backdrop or flat artwork                                                                                                                     |
| 1             | Resident pet and worn hat                                                                                                                    |
| 2             | Unobstructed glass                                                                                                                           |
| 3             | Lamp                                                                                                                                         |
| 4–103         | Upright furniture and visiting buddies: 4 + floor baseline (exclusive bottom row, clamped to 99)                                             |
| 129–143       | Wall furniture: 128 + protrusion in logical pixels                                                                                           |
| 144–243       | Horizontal support: 144 + floor baseline. Cast at the furniture baseline but receive at the pixel's row, so a pet can cast onto its cushion. |

Window light (including moonlight) and the lamp have separate contact shadows. High quality can trace both against triangles built from opaque row spans at the corresponding support depth. Without hardware acceleration the shader tests the same silhouettes at discrete depths. Cache both channels over the full scene for reuse in direct shading and diffuse transport. The lamp’s base decides which side of the paws receives its shadow, independent of the window.

Each lamp defines an emitting radius, a beam (diffuse, downward or horizontal) and a pulse (steady, fire or magical). Use a continuous spatial falloff. Spread shadow samples according to source radius and distance from the blocker, testing both support layers. Attenuate the affected light, not the entire surface. Use the same intensity for direct light, reflected light, bloom and scattering.

Integrate scattering and extinction from the viewer to the receiving surface in 3, 5 or 8 slices. Indoor air remains present in clear weather. Vary density with weather and drifting noise, project shafts through the exposed panes, and test visibility along the path to each primary source. Low retains mist and shafts with fewer samples. Keep the volume separate from the drawn art, including when paused.

Drive daylight, golden hour and moon phase from the clock, respecting fixed window times. Generate weather fronts and gusts from smooth, seeded noise over time. The shader moves particles on a separate clock so changes in wind and precipitation do not restart the animation. Disable flashes and moving effects for Reduce Motion. Mist, seasonal particles, water reflections and open flames can be isolated in developer settings.

Regional forecasts require both server availability and a device opt-in. Only a visible, active room in automatic weather mode outside Data protection mode requests `/app/v1/weather`. The server rounds network location to a whole-degree grid, shares cached conditions across each cell and returns only a weather category. Do not request GPS. Fall back to procedural weather when the request fails. Fade between fronts over four seconds, passing through zero precipitation when switching rain and snow.

Each visiting buddy and its hat share a stable paw depth from the visit slot, not the current pose. Ignore selection outlines. Rays start just beyond the receiver's own plane, so pets can shade one another without shading themselves. Window rays follow the steeper floor projection at the paws and the window direction on raised surfaces. When visitors extend above the floor, place a second lamp shadow receiver two pixels behind the last row so those buddies can cast onto the wall.

For one diffuse bounce, trace from each pixel to visible panes along the sky direction and to the lamp along its own line of sight. On Metal, sweep that directly lit color across the entire drawing in 32 directions on High or 16 on Medium. Each line carries incoming radiance to the next pixel: the painted backdrop scatters part of it, opaque furniture, the pets and lamp stop it and can reflect from their lit side, and glass lets it escape. Average the incoming directions before tinting the receiving surface. Low skips the solve.

On High, sweep the first window and lamp reflections again in 16 directions with 45% gain. Keep the same opaque barriers on both passes. Cache the window and lamp responses separately until the art, mask, light geometry or quality settings change. The display pass combines them with the current sky, weather and flame intensity. This keeps flicker and lightning responsive without rerunning transport or accumulating history when the room is still.

The optics map stores emitted RGB independently of painted brightness. The low three bits of its fourth byte are a category, not opacity: backdrop (0), fur (1), soft material (2), hard material (3), primary lamp (4), glass (5), accessory (6) or eye highlight (7). The upper five bits identify the visitor slot (1–20, otherwise zero), keeping contacts between adjacent coats distinct. The window and primary lamp have dedicated lighting passes. Visible lamp cores tint the lamp's direct light, bounce and bloom without counting as extra emitters.

Mark the open eye pixels in the posed sprite. Treat them as fur for contact and edge detection, but reflect the visible sky, lamp and indirect colored light at a fixed point within each eye, including the dog's one-pixel-wide eyes. Blinks and covering layers remove the mark. Catchlights neither emit light nor seed bloom.

Cache visible glass, exposed background and bed coverage from the same paint order as the room. Draw outdoor events only on window glass, clip moving study pieces behind the bed, and subtract moving silhouettes before drawing background effects. Glass optics on material 2 identify a pane; the same optics on material 0 on the floor identify reflective water. Stamp water before furniture so reflections cannot paint over objects.

Only visible additional emitters trigger the colored light solve. Sweep light from those pixels to the first opaque surfaces in 64 directions on High or 32 on Medium, then sweep their diffuse reflections in 32 or 16 directions respectively. Reuse the directional scratch textures after the window and lamp passes. Do not sample cached emission when a source disappears, indirect light is off or the profile drops to Low.

For ambient occlusion, use the painters’ opaque pixels, not the colors of the final image. The low four bits of relief are local height, bits 4–6 select the support plane (wall, floor or tabletop), and bit 7 prevents an object from receiving ground occlusion. A protected pixel can still block its neighbors and receive contact shading from a different material. A lamp’s base sits on its own support, the rug rises just one step, and only the lower rows of a grounded sprite obstruct the floor. Cache the static maps by room and decor; copy them before stamping moving solids, visitors, lamp, pet and foreground layers in paint order. Do not count painted floor shadows as solid geometry.

Metal estimates how much of the ambient hemisphere is hidden by the steepest nearby rise in each direction. Sample within a plane except at the wall–floor junction. Low, Medium and High use 4, 8 and 16 directions out to 2, 4 and 6 logical pixels respectively. A tier change rebuilds the field. A geometry change recomputes only the band of changed rows plus the sampling radius on both sides. Weight nearby obstructions by the direction of available light and apply the result more strongly to ambient and bounced illumination than to direct light. This pass never changes the projected or traced caster.

Solve short-range contact between adjacent objects alongside ground occlusion. Changes to source color alone do not invalidate the contact field. For rim lighting, sample exposed edges on the pixel grid, weighted by the incoming light. Approximate subsurface scattering inside fur and other soft silhouettes with wavelength-dependent attenuation over a few pixels. Hard surfaces reflect at their edges but do not transmit. Neither effect blurs the original art or enlarges the silhouette.

## Considered options

- A Skia image filter would retain the canvas but would not give the room direct control of Metal acceleration structures, command timing or presentation.
- Radiance cascades reduce distant sampling at larger resolutions. On this 18,000-pixel grid, parallel line sweeps reuse each ray segment across receivers, visit each pixel once per direction, and avoid interpolating across thin silhouettes between cascade levels.
- Embedding a full game engine would introduce another scene graph and asset pipeline for one small view. A native view lets the existing player keep ownership of poses and hit tests.
- Use Metal directly on iOS, Vulkan on Android and WebGL2 in browsers. Share the projected shader passes between Vulkan and WebGL2 rather than shipping two translations. Build SPIR-V with the NDK at compile time; load the browser pipeline only for a lit room.

## Consequences

Only Metal on Apple9 or newer can use hardware tracing on High. The projected GLSL paths use bounded gathers rather than Metal's full sweeps so the same passes can run on WebGL2 without compute shaders. They upload changed rows, cache shadows, occlusion, direct light and first bounce, then gather a second bounce on High in the final crop. Prefer half-float transport targets; use packed RGBA8 where unavailable. Distant spill and rounding can differ from Metal. The uniform block has nine 16-byte slots, with unsigned flags at byte 64.

The graphics profile is local to the device. Auto changes effect cost rather than the pixel grid. The overlay measures scene GPU time relative to the frame budget, not total GPU utilization. Missing timers and unavailable process or thermal measurements show a dash. A missing native module, failed initialization or lost context leaves the original canvas available.

Convert unlit artwork to linear reflectance. Estimate normals from relief and silhouette edges, use material-specific roughness, and sample the room for reflections on water and glass. Combine linear light before exposure, highlight roll-off and display conversion. Live Medium and High frames can reuse the previous result when inputs are stable; reject large pixel changes and invalidate history on scene changes. Still frames and diagnostic views bypass accumulation.

Relief estimates local contact, not world-space depth. The two support planes retain one hidden layer, not an arbitrary stack. Reflections and scattering use the available drawing; there is no geometry beyond it.
