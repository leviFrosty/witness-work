enum RoomShader {
  static let catchlightGain = 0.435

  static let common = """
  #include <metal_stdlib>
  using namespace metal;

  struct Light {
    float4 lamp;
    float4 sky;
    float4 weather;
    float4 tuning;
    uint4 flags;
    float4 lampTint;
    float rearWall;
    float sourceRadius;
    float beam;
    float pulse;
    float4 air;
    float4 celestial;
    uint renderScale;
    float historyWeight;
  };

  float3 toLinear(float3 color) {
    return select(pow((color + .055) / 1.055, float3(2.4)), color / 12.92, color <= .04045);
  }

  float lampField(float2 point, constant Light& light) {
    float2 delta = point - light.lamp.xy;
    float radius = max(.5, light.sourceRadius);
    float distance2 = dot(delta, delta);
    float axis = light.beam < 0. ? abs(delta.x) : delta.y;
    float cone = smoothstep(.52, .96, axis * rsqrt(distance2 + radius * radius));
    float profile = mix(1., .23 + 1.22 * cone, abs(light.beam) * smoothstep(0., radius * 2., sqrt(distance2)));
    float reach = 16. + radius;
    return profile / (1. + distance2 / (reach * reach));
  }

  float hashCell(float2 cell) {
    float3 bits = fract(cell.xyx * float3(.1031, .1030, .0973));
    bits += dot(bits, bits.yzx + 33.33);
    return fract((bits.x + bits.y) * bits.z);
  }

  float2 contactAt(float2 point, constant Light& light, texture2d<uint, access::read> surface,
                   texture2d<float, access::read> visibility) {
    return light.flags.y & 1 ? visibility.read(uint2(point)).rg : float2(0.);
  }

  float casterDepth(uint material) {
    if (material == 1) return \(RoomUniforms.petBaseline).;
    if (material >= 144) return float(material) - 144.;
    return material >= 128 ? 128. - float(material) : float(material) - 4.;
  }
  """

  static let shadowPass = """

  constant float2 emitterDisk[9] = {
    float2(0.), float2(.52, .22), float2(-.52, -.22), float2(-.22, .52), float2(.22, -.52),
    float2(.85, -.36), float2(-.85, .36), float2(.36, .85), float2(-.36, -.85)
  };

  float directLoss(Casters casters, float3 origin, float baseline, constant Light& light, bool candle) {
    bool wall = origin.z <= 0.;
    float range = float(\(RoomUniforms.shadowRows));
    float limit = wall ? 15.5 + origin.z : range;
    float upright = smoothstep(0., 8., origin.z - origin.y);
    float spread = wall ? .085 : mix(.18, .095, upright);
    float2 fromFloor = float2(-light.sky.y * 2.45, -4.5);
    float2 fromUpright = float2(-light.sky.y, -1.);
    float3 direction = float3(mix(fromFloor, fromUpright, upright), -1.);
    if (wall) direction.xy = float2(-light.sky.y * .43, -.58);
    if (candle) {
      float2 delta = light.lamp.xy - origin.xy;
      if (wall) {
        direction.xy = .68 * delta / max(1., length(delta));
        spread = .68 * light.sourceRadius / max(8., length(delta));
      } else {
        float toLamp = light.lamp.y + light.tuning.y - origin.z;
        spread = light.sourceRadius / max(4., abs(toLamp));
        limit = min(limit, abs(toLamp));
        direction.z = sign(toLamp);
        float slope = clamp(delta.x / max(12., light.sky.w - light.lamp.y), -2.35, 2.35);
        float2 floorSlope = float2(slope, -3.5 + direction.z);
        float2 towardLight = delta / max(4., abs(toLamp));
        direction.xy = mix(floorSlope, towardLight, upright);
      }
    }
    float toSupport = (baseline - origin.z) * direction.z;
    if (toSupport > 0.) limit = min(limit, toSupport - .001);
    if (limit <= .5) return 0.;
    int count = light.flags.x == 0 || spread <= 0. ? 1 : light.flags.x == 1 ? 5 : 9;
    float loss = 0.;
    for (int tap = 0; tap < count; ++tap) {
      float3 slope = direction + float3(emitterDisk[tap] * spread, 0.);
      float depth = blockerDistance(casters, origin, slope, limit);
      if (depth >= limit) continue;
      float opacity = wall ? .48 * exp2(-depth * .12)
                           : mix(exp2(-depth * .25), exp2(-depth * .045), .36);
      loss += opacity * (1. - smoothstep(.8 * range, range, depth));
    }
    return loss / float(count);
  }

  float4 shadowAt(Casters casters, uint2 pixel, uint material, constant Light& light) {
    if (material == 2 || material == 3) return 0.;
    float2 point = float2(pixel) + .5;
    float baseline = material == 0 ? (point.y < \(RoomUniforms.floorTop). ? 0. : point.y) : casterDepth(material);
    float3 origin = float3(point + .0005, material >= 144 ? point.y : baseline);
    float sky = directLoss(casters, origin, baseline, light, false);
    float lamp = light.lamp.z > 0. ? directLoss(casters, origin, baseline, light, true) : 0.;
    if (baseline <= 0. && light.rearWall > 0. && light.lamp.z > 0.) {
      float3 wall = float3(origin.xy, light.rearWall);
      lamp = max(lamp, .55 * directLoss(casters, wall, light.rearWall, light, true));
    }
    return float4(sky, lamp, 0., 0.);
  }
  """

  static let raster = common + """

  using Casters = texture2d<uint, access::read>;

  bool castsAt(uint material, float depth) {
    return (material == 1 || material >= 4) && casterDepth(material) == depth;
  }

  float blockerDistance(Casters surface, float3 origin, float3 slope, float limit) {
    float2 size = float2(surface.get_width(), surface.get_height());
    float first = fract(origin.z) == 0. ? 1. : .5;
    for (float step = first; step < limit; step += 1.) {
      float3 hit = origin + slope * step;
      if (any(hit.xy < 0.) || any(hit.xy >= size)) break;
      uint2 layers = surface.read(uint2(hit.xy)).rg;
      if (castsAt(layers.x, hit.z) || castsAt(layers.y, hit.z)) return step;
    }
    return limit;
  }
  """ + shadowPass + """

  kernel void projectedOcclusion(constant Light& light [[buffer(1)]],
                                 texture2d<float, access::write> result [[texture(0)]],
                                 Casters surface [[texture(1)]],
                                 uint2 pixel [[thread_position_in_grid]]) {
    result.write(shadowAt(surface, pixel, surface.read(pixel).r, light), pixel);
  }

  vertex float4 cover(uint vertexID [[vertex_id]]) {
    float2 coord = float2((vertexID << 1) & 2, vertexID & 2);
    return float4(coord * 2.0 - 1.0, 0, 1);
  }

  float particle(float2 pos, float spacing, float2 radius, float seed, float density) {
    float2 grid = pos / spacing;
    float2 cell = floor(grid) + seed;
    float chance = hashCell(cell);
    float2 center = .22 + .56 * float2(hashCell(cell + 5.2), hashCell(cell - 13.4));
    float2 delta = (fract(grid) - center) * spacing / radius;
    return chance < density ? (1.0 - smoothstep(.22, 1.12, length(delta))) : 0.0;
  }

  float3 materialColor(uint layer, float3 color) {
    if (layer == 0) return color * .18;
    if (layer == 1) return float3(1., .59, .24);
    if (layer == 2) return float3(.31, .69, 1.);
    if (layer == 3) return float3(1., .95, .32);
    if (layer >= 144) return float3(.67, .49, 1.);
    if (layer >= 128) return float3(1., .39, .65);
    return float3(.25, .87, .60);
  }

  enum OpticalMaterial : uint { Backdrop, Fur, Soft, Hard, PrimaryLamp, Glass, Hat, EyeGlint };

  uint rawOpticalTag(float4 optics) {
    return uint(round(optics.a * 255.));
  }

  uint opticalTag(float4 optics) {
    uint tag = rawOpticalTag(optics);
    return (tag & 7u) == EyeGlint ? (tag & ~7u) | Fur : tag;
  }

  uint opticalMaterial(float4 optics) {
    return opticalTag(optics) & 7u;
  }

  bool shadeableObject(uint material) {
    return material == Fur || material == Soft || material == Hard || material == Hat || material == PrimaryLamp;
  }

  float3 emittedAt(uint2 pixel, constant Light& light, texture2d<half, access::read> emission) {
    if (light.flags.x > 0 && (light.flags.y & 4) && (light.flags.y & 256)) {
      return float3(emission.read(pixel).rgb);
    }
    return 0.;
  }

  float3 pupilColor(uint2 pixel, float tag, texture2d<float, access::read> optics,
                    texture2d<float, access::read> art, thread uint& anchorWidth) {
    uint2 right = pixel + uint2(1, 0);
    bool hasRight = optics.read(right).a == tag;
    uint2 other = hasRight ? right : pixel - uint2(1, 0);
    uint2 below = pixel + uint2(0, 1);
    bool hasBelow = optics.read(below).a == tag;
    float3 pupil = art.read(pixel).rgb;
    if (!hasRight && optics.read(other).a != tag) {
      uint2 vertical = hasBelow ? below : pixel - uint2(0, 1);
      if (optics.read(vertical).a != tag || any(art.read(vertical).rgb != pupil))
        return min(pupil, float3(.11, .09, .12));
      if (hasBelow) anchorWidth = 1;
      return pupil;
    }
    if (hasRight && hasBelow && optics.read(pixel + uint2(1, 1)).a == tag) anchorWidth = 2;
    return min(pupil, art.read(other).rgb);
  }

  float3 eyeReflection(float3 pupil, float3 sky, float3 lamp, float3 emitted, float blocked) {
    float3 incident = (1. - blocked) * (1.35 * sky + 2.8 * lamp + .72 * sqrt(emitted));
    float3 lift = incident * rsqrt(1. + dot(incident, incident));
    return \(catchlightGain) * (1. - pupil) * lift;
  }

  """ + atmosphereInputs + outdoorSky + precipitationShader + roomAtmosphere + materials + """

  float3 displayColor(float3 linear) {
    float3 color = max(linear, float3(0.));
    return select(1.055 * pow(color, float3(1. / 2.4)) - .055, 12.92 * color, color <= .0031308);
  }

  float lampPower(float power, float pulse, Air air) {
    if (!air.moving || pulse == 0.) return power;
    float clock = air.clock;
    float wave = pulse < 0. ? .064 * sin(clock * 1.7) :
      .039 * sin(clock * 4.3) + .022 * sin(clock * 7.1) + .038 * (airNoise(float2(clock * 8., 8.4)) - .5);
    return power * (1. + abs(pulse) * wave);
  }

  fragment float4 lightRoom(float4 position [[position]],
                            texture2d<float, access::read> art [[texture(0)]],
                            texture2d<uint, access::read> surface [[texture(1)]],
                            texture2d<float, access::read> visibility [[texture(2)]],
                            texture2d<half, access::read> window [[texture(3)]],
                            texture2d<half, access::read> candle [[texture(4)]],
                            texture2d<float, access::read> ambient [[texture(5)]],
                            texture2d<float, access::read> optics [[texture(6)]],
                            texture2d<half, access::read> emission [[texture(7)]],
                            texture2d<float, access::read> history [[texture(8)]],
                            texture2d<uint, access::read> relief [[texture(9)]],
                            constant Light& light [[buffer(0)]]) {
    float2 point = position.xy / float(light.renderScale) + light.tuning.zw;
    uint2 pixel = uint2(point);
    float2 center = float2(pixel) + .5;
    uint layer = surface.read(pixel).r;
    float4 optical = optics.read(pixel);
    uint tag = opticalTag(optical);
    uint material = tag & 7;
    bool eye = (rawOpticalTag(optical) & 7) == EyeGlint;
    uint anchorWidth = 0;
    float3 painted = eye ? pupilColor(pixel, optical.a, optics, art, anchorWidth) : art.read(pixel).rgb;
    float3 albedo = toLinear(painted);
    bool pane = layer == 2 && material == Glass;
    bool luminousLamp = material == PrimaryLamp && any(optical.rgb > 0.);
    bool pet = layer == 1 || tag >= 8;
    float blocked = ((light.flags.y & 32u) != 0) && !luminousLamp ? ambient.read(pixel).r : 0.;
    int pass = int(light.flags.w);
    if (pass == 1) return float4(materialColor(pet ? 1u : layer, painted), 1.);
    if (pass == 3) return float4(float3(saturate(1. - 3. * blocked)), 1.);
    if (pass == 4) return float4(optical.rgb, 1.);
    if (pass == 10) {
      uint behind = volumeLayers(point, surface).y;
      float depth = volumeDepth(layer, point.y, light);
      float hidden = behind == 0 ? 0. : volumeDepth(behind, point.y, light);
      return float4(depth / frontDepth, hidden / frontDepth, behind == 0 ? 0. : .8, 1.);
    }
    float3 normal = roomNormal(pixel, tag, light, surface, relief, optics);
    if (pass == 11) return float4(.5 + .5 * normal, 1.);
    Air air = roomAir(light);
    float daylight = light.sky.z;
    float shade = cloudShade(point, air, light);
    float sun = light.sky.x * (1. - .54 * air.wet) * (1. - .38 * shade);
    float3 sunlight = skyTint(mix(float3(.50, .65, 1.), float3(1., .88, .66), daylight), light, air);
    float flame = lampPower(light.lamp.z, light.pulse, air);
    float3 sky = sunlight * (sun + air.flash);
    float3 lamp = light.lampTint.rgb * (flame * (1. + .72 * (1. - light.lamp.z)));
    float pulseScale = light.lamp.z > 0. ? flame / light.lamp.z : 1.;
    float2 contact = ((light.flags.y & 1u) != 0) ? visibility.read(pixel).rg : float2(0.);
    float3 bounceLight = 0.;
    float3 emitted = emittedAt(pixel, light, emission);
    if (light.flags.x > 0 && (light.flags.y & 4) && layer != 2) {
      bounceLight = .65 * sky * float3(window.read(pixel).rgb) + .56 * lamp * float3(candle.read(pixel).rgb);
    }
    if (luminousLamp) emitted = float3(0.);
    float3 decor = (1. - blocked) * emitted;
    float2 fromPane = float2(37, 27) - point;
    float2 towardLamp = light.lamp.xy - point;
    float paneFalloff = exp2(-length(fromPane) * .014);
    float travel = 34. + .57 * (point.y - 62.);
    float2 projected = point - float2(light.sky.y, 1.) * travel;
    float pool = smoothstep(56., 65., point.y) * volumePane(projected, surface);
    float3 skyLight = sky * (1. - contact.x) * (.78 * paneFalloff + .72 * pool);
    float2 samplePoint = light.lamp.xy - towardLamp / mix(1., pulseScale, .6);
    float3 lampLight = lamp * (1. - contact.y) * lampField(samplePoint, light);
    float3 windowDir = normalize(float3(fromPane, 46.));
    float3 lampDir = normalize(float3(towardLamp, 24.));
    float skyFacing = .6 + .4 * saturate(dot(normal, windowDir));
    float lampFacing = .5 + .5 * saturate(dot(normal, lampDir));
    float3 direct = .73 * skyFacing * skyLight + 1.56 * lampFacing * lampLight;
    float3 fill = mix(float3(.096, .105, .19), float3(.62, .64, .70), daylight);
    fill *= 1. - .19 * shade - .09 * air.wet;
    fill += flame * float3(.26, .20, .15) * (1. - .76 * daylight);
    if (pet) fill = mix(fill, float3(.77, .77, .82), .43);
    float ambientVisibility = 1. - min(.58, 1.55 * blocked);
    float3 color = albedo * (fill * ambientVisibility + direct * (1. - .55 * blocked));
    color += (.045 + .92 * albedo) * (ambientVisibility * bounceLight + .83 * decor);
    float3 edges = float3(0.);
    float4 volume = float4(0., 0., 0., 1.);
    float3 bloom = eye ? float3(0.) : emissionBloom(point, sky, lamp, light, surface, art, optics);
    if ((light.flags.y & 16u) != 0 && !eye && flame > 0.) {
      float width = (4.8 + .68 * light.sourceRadius) * pulseScale;
      float halo = exp2(-dot(towardLamp, towardLamp) / (width * width));
      bloom += (.13 + .12 * (1. - light.lamp.z)) * lamp * halo * (1. - contact.y);
    }
    if (pane) {
      color = toLinear(windowWeather(center, painted, light, air, shade, flame, art, surface));
      color += materialLight(point, layer, tag, normal, albedo, skyLight, lampLight, decor, air, light, surface, art, optics);
    } else if (luminousLamp) {
      color = albedo * (1. + .42 * flame) + .36 * lamp + .28 * sqrt(flame) * float3(1., .84, .52);
    } else if (!eye) {
      if (((light.flags.y & 64u) != 0) && shadeableObject(material)) {
        float rim = smoothstep(.08, .34, 1. - normal.z);
        float3 incident = skyLight * max(0., dot(normal.xy, windowDir.xy)) + decor;
        if (material != PrimaryLamp) incident += lampLight * max(0., dot(normal.xy, lampDir.xy));
        edges = (material == Fur ? .19 : .085) * rim * incident * (1. - blocked);
        color += edges;
      }
      float3 response = materialLight(point, layer, tag, normal, albedo, skyLight, lampLight, decor, air, light, surface, art, optics);
      if (material == Fur || material == Hat || material == Soft) edges += response;
      color += response;
      if (((light.flags.y & 256u) != 0) && material != PrimaryLamp) color += optical.rgb * (.08 + .44 * albedo);
      if (layer == 0 && material == Backdrop && ((light.flags.y & 4096u) != 0) && air.moving && light.lampTint.w > .5 && flame > 0.) {
        color += flame * (1. - contact.y) * candlePlume(point, air, light, painted, art, optics, surface);
      }
      volume = roomVolume(point, layer, sky, lamp, decor, contact, air, light, surface);
      color = color * volume.a + volume.rgb;
    }
    if (pass == 5) return float4(displayColor(4. * edges), 1.);
    if (pass == 6) return float4(displayColor(decor), 1.);
    if (pass == 7) return float4(displayColor(.56 * direct), 1.);
    if (pass == 8) return float4(float3(6. * (1. - volume.a)), 1.);
    if (pass == 9) return float4(displayColor(3. * volume.rgb), 1.);
    if (pass == 12) return float4(displayColor(3. * bloom), 1.);
    if (pass == 13) return float4(displayColor(skyLight), 1.);
    if (pass == 14) return float4(displayColor(lampLight), 1.);
    if (pass == 15) return float4(displayColor(2. * bounceLight), 1.);
    color = displayColor(exposedColor(color + bloom, daylight, air.flash, flame, pane));
    if (anchorWidth > 0) {
      float2 anchor = center + float2(anchorWidth == 1 ? 0. : .5, .5);
      float2 visible = ((light.flags.y & 1u) != 0) ? 1. - visibility.read(uint2(anchor)).rg : float2(1.);
      float3 highlight = visible.x * sky * exp2(-distance(anchor, float2(37, 27)) * .012);
      color += eyeReflection(painted, highlight, visible.y * lamp * lampField(anchor, light), emitted, blocked);
    }
    if (pass == 2) color = .25 + 3. * (color - painted);
    color = saturate(color);
    if (light.historyWeight > 0.) {
      float3 previous = history.read(uint2(position.xy)).rgb;
      float3 difference = abs(color - previous);
      float change = max(difference.r, max(difference.g, difference.b));
      float weight = light.historyWeight * (1. - smoothstep(.012, .065, change));
      color = mix(color, previous, weight);
    }
    return float4(color, 1.);
  }

  fragment float4 presentRoom(float4 position [[position]],
                              texture2d<float, access::read> room [[texture(0)]],
                              constant float2& viewport [[buffer(0)]]) {
    uint2 extent = uint2(room.get_width(), room.get_height());
    float2 uv = position.xy / max(viewport, float2(1.));
    uint2 pixel = min(uint2(uv * float2(extent)), extent - 1);
    return room.read(pixel);
  }
  """

  static let contact = common + """

  #include <metal_raytracing>
  using namespace metal::raytracing;
  using Casters = primitive_acceleration_structure;

  float blockerDistance(Casters caster, float3 origin, float3 slope, float limit) {
    intersector<triangle_data> probe;
    ray path;
    path.origin = origin;
    path.direction = slope;
    path.min_distance = .001;
    path.max_distance = limit;
    auto hit = probe.intersect(path, caster);
    if (hit.type != intersection_type::triangle) return limit;
    float halfPixelSteps = round(hit.distance * 2.);
    return halfPixelSteps * .5;
  }
  """ + shadowPass + """

  kernel void occlusion(Casters caster [[buffer(0)]],
                        constant Light& light [[buffer(1)]],
                        texture2d<float, access::write> result [[texture(0)]],
                        texture2d<uint, access::read> surface [[texture(1)]],
                        uint2 pixel [[thread_position_in_grid]]) {
    result.write(shadowAt(caster, pixel, surface.read(pixel).r, light), pixel);
  }
  """
}
