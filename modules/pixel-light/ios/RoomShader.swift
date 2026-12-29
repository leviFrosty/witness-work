enum RoomShader {
  static let catchlightGain = 0.345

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
    float4 air;
    float4 celestial;
  };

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

  float directLoss(Casters casters, float3 origin, float baseline, constant Light& light, bool candle) {
    bool wall = origin.z <= 0.;
    float limit = wall ? 15.5 + origin.z : float(\(RoomUniforms.shadowRows));
    float upright = smoothstep(0., 8., origin.z - origin.y);
    float2 fromFloor = float2(-light.sky.y * 2.45, -4.5);
    float2 fromUpright = float2(-light.sky.y, -1.);
    float3 direction = float3(mix(fromFloor, fromUpright, upright), -1.);
    if (wall) direction.xy = float2(-light.sky.y * .43, -.58);
    if (candle) {
      float2 delta = light.lamp.xy - origin.xy;
      if (wall) {
        direction.xy = .68 * delta / max(1., length(delta));
      } else {
        float toLamp = light.lamp.y + light.tuning.y - origin.z;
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
    int radius = light.flags.x == 0 ? 0 : 1;
    float loss = 0.;
    for (int tap = -radius; tap <= radius; ++tap) {
      float3 slope = direction + float3(tap * (wall ? .075 : .19), 0., 0.);
      float depth = blockerDistance(casters, origin, slope, limit);
      if (depth < limit) loss += wall ? .48 * exp2(-depth * .12) : exp2(-depth * .21);
    }
    return loss / float(2 * radius + 1);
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

  float blockerDistance(Casters surface, float3 origin, float3 slope, float limit) {
    float2 size = float2(surface.get_width(), surface.get_height());
    float first = fract(origin.z) == 0. ? 1. : .5;
    for (float step = first; step < limit; step += 1.) {
      float3 hit = origin + slope * step;
      if (any(hit.xy < 0.) || any(hit.xy >= size)) break;
      uint material = surface.read(uint2(hit.xy)).r;
      if ((material == 1 || material >= 4) && casterDepth(material) == hit.z) return step;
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

  float3 precipitation(float2 point, float3 color, constant Light& light) {
    float wet = light.weather.x, storm = light.weather.y;
    if (wet <= 0) return color;
    bool snow = light.weather.z > .5;
    float clock = light.lamp.w;
    float gust = sin(clock * .73) + .45 * sin(clock * 1.67);
    float2 fall = float2(-.8 - 7.0 * storm, snow ? 6.0 : 31.0);
    float2 field = point - clock * fall;
    field.x += gust * (snow ? 1.7 : .35) + point.y * (.14 + .38 * storm);
    float amount = particle(field, 7., snow ? float2(.84) : float2(.58, 1.8), 3., .54 + .44 * storm);
    if (light.flags.x > 0) {
      amount += .66 * particle(point - clock * fall * 1.47 + float2(gust, 0), 5.,
                                snow ? float2(.72) : float2(.58, 1.25), 19., .27 + .55 * storm);
      if (!snow) {
        float drops = particle(point - float2(0, clock * .72), 8., float2(.86, 1.2), 51., .68);
        color += drops * wet * float3(.16, .19, .23);
      }
    }
    color *= 1.0 - wet * (.08 + .09 * storm);
    return mix(color, float3(.87, .93, 1.), saturate(amount * wet * (snow ? .84 : .57) + .13 * storm));
  }

  float shafts(float2 point, constant Light& light) {
    if (point.y < 11. || point.x > 130.) return 0.;
    float sum = 0.;
    uint steps = 3 + 3 * light.flags.x;
    for (uint step = 0; step < steps; ++step) {
      float depth = (float(step) + .5) / float(steps);
      float2 projected = point - float2(light.sky.y, 1.) * depth * 76.;
      float2 offset = abs(projected - float2(37, 27));
      float2 transmission = smoothstep(.7, 2.8, offset) * (1. - smoothstep(float2(18, 15), float2(22, 18), offset));
      sum += transmission.x * transmission.y * (1. - .62 * depth);
    }
    return sum / float(steps);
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
    float3 incident = (1. - blocked) * (1.35 * sky + 2.8 * lamp + 1.15 * sqrt(emitted));
    float3 lift = incident * rsqrt(1. + dot(incident, incident));
    return \(catchlightGain) * (1. - pupil) * lift;
  }

  constant int2 faces[] = {{1,0}, {0,1}, {-1,0}, {0,-1}};

  float3 edgeLighting(uint2 pixel, uint tag, float3 albedo, constant Light& light,
                      float3 skyLight, float3 lampLight, float3 emitted,
                      texture2d<float, access::read> optics, texture2d<half, access::read> emission) {
    uint material = tag & 7u;
    bool rim = light.flags.y & 64;
    bool scatter = (light.flags.y & 128) && (material == Fur || material == Soft || material == Hat);
    if (!shadeableObject(material) || (!rim && !scatter)) return 0.;
    if (material == PrimaryLamp) lampLight = 0.;
    float2 point = float2(pixel) + .5;
    float2 toWindow = float2(37, 27) - point, toLamp = light.lamp.xy - point;
    toWindow /= max(1., length(toWindow));
    toLamp /= max(1., length(toLamp));
    float highlight = material == Fur ? .13 : (material == Hard || material == PrimaryLamp) ? .064 : .095;
    float transmission = material == Fur ? .065 : material == Hat ? .028 : .045;
    uint reach = scatter ? 1 + light.flags.x : 1;
    float3 reflection = 0., diffusion = 0.;
    for (uint face = 0; face < 4; ++face) {
      int2 normal = faces[face];
      for (uint step = 1; step <= reach; ++step) {
        uint2 sample = uint2(int2(pixel) + normal * int(step));
        if (sample.x >= optics.get_width() || sample.y >= optics.get_height()) break;
        float4 adjacent = optics.read(sample);
        if (opticalTag(adjacent) == tag) continue;
        uint other = opticalMaterial(adjacent);
        bool open = other == Backdrop || other == Glass;
        float2 facing = saturate(float2(dot(float2(normal), toWindow), dot(float2(normal), toLamp)));
        float3 incident = open ? skyLight * facing.x : 0.;
        if (open || other == PrimaryLamp) incident += lampLight * facing.y;
        if (open || (other != PrimaryLamp && any(adjacent.rgb > 0.))) {
          uint2 boundary = uint2(int2(sample) - normal);
          incident += step == 1 ? emitted : emittedAt(boundary, light, emission);
        }
        if (rim && step == 1) reflection = max(reflection, incident);
        if (scatter) {
          float3 attenuation = exp2(-float(step - 1) * float3(1.05, 1.55, 2.1));
          diffusion = max(diffusion, incident * attenuation);
        }
        break;
      }
    }
    return highlight * reflection + transmission * diffusion * (.48 + .52 * albedo);
  }
  """ + atmosphereInputs + outdoorSky + precipitationShader + roomAtmosphere + """

  fragment float4 lightRoom(float4 position [[position]],
                            texture2d<float, access::read> art [[texture(0)]],
                            texture2d<uint, access::read> surface [[texture(1)]],
                            texture2d<float, access::read> visibility [[texture(2)]],
                            texture2d<half, access::read> window [[texture(3)]],
                            texture2d<half, access::read> candle [[texture(4)]],
                            texture2d<float, access::read> ambient [[texture(5)]],
                            texture2d<float, access::read> optics [[texture(6)]],
                            texture2d<half, access::read> emission [[texture(7)]],
                            constant Light& light [[buffer(0)]]) {
    uint2 pixel = uint2(position.xy) + uint2(light.tuning.zw);
    float2 point = float2(pixel) + .5;
    uint layer = surface.read(pixel).r;
    float4 optical = optics.read(pixel);
    uint tag = opticalTag(optical);
    bool eye = (rawOpticalTag(optical) & 7u) == EyeGlint;
    uint anchorWidth = 0;
    float3 albedo = eye ? pupilColor(pixel, optical.a, optics, art, anchorWidth) : art.read(pixel).rgb;
    float3 color = albedo;
    bool atmosphere = light.celestial.w > 0.;
    Air air = roomAir(light);
    float clock = atmosphere ? air.clock : light.lamp.w;
    float wet = atmosphere ? air.wet : light.weather.x;
    float flash = atmosphere ? air.flash : light.weather.w;
    uint effects = light.flags.y;
    uint material = tag & 7u;
    bool pane = layer == 2 && material == Glass;
    bool background = layer == 0 && material == Backdrop;
    bool luminousLamp = material == PrimaryLamp && any(optical.rgb > 0.);
    float blocked = (effects & 32) && !luminousLamp ? ambient.read(pixel).r : 0.;
    if (light.flags.w == 3) return float4(float3(saturate(1. - 3. * blocked)), 1.);
    if (light.flags.w == 4) return float4(optical.rgb, 1.);
    float3 emitted = layer == 2 || luminousLamp ? 0. : emittedAt(pixel, light, emission);
    float3 diffuse = (1. - blocked) * (.58 + .42 * albedo);
    float3 emittedGI = .30 * diffuse * emitted;
    float sun = light.sky.x * (1. - .54 * wet);
    float3 sunlight = mix(float3(.52, .66, 1.), float3(1., .83, .52), light.sky.z);
    float shade = atmosphere ? cloudShade(point, air, light) : 0.;
    if (atmosphere) {
      sunlight = skyTint(sunlight, light, air);
      sun *= 1. - .38 * shade;
    }
    float3 tint = light.lampTint.rgb;
    float flame = light.lamp.z * (1. + .038 * sin(clock * 4.3) + .021 * sin(clock * 7.1));
    if (atmosphere && !air.moving) flame = light.lamp.z;
    float lampDistance = distance(point, light.lamp.xy);
    float lamp = flame * exp2(-lampDistance * .054);
    float3 edges = 0.;
    float2 contact = 0.;
    if (pane) {
      if (atmosphere) {
        color = windowWeather(point, color, light, air, shade, flame, art, surface);
      } else {
        color = precipitation(point, color, light);
        color += flash * float3(.16, .18, .22);
      }
    } else {
      contact = contactAt(point, light, surface, visibility);
      bool pet = layer == 1 || tag >= 8;
      float2 power = float2(sun + flash, flame);
      float shadow = dot(contact, power) * (.18 + .18 * max(power.x, power.y)) / max(.12, power.x + power.y);
      float volume = 0.;
      if (effects & 2) {
        if (!atmosphere) volume = shafts(point, light);
        else if (background) volume = scatteredShafts(point, light, surface);
      }
      float sunbeam = volume * (sun + flash) * (pet ? .29 : 1.) * (1. - contact.x);
      float3 catchLight = 0.;
      if (anchorWidth > 0 || ((effects & (64 | 128)) && !luminousLamp)) {
        float3 skyLight = (sun + flash) * (1. - contact.x) * sunlight;
        float3 lampLight = lamp * (1. - contact.y) * tint;
        if (anchorWidth > 0) {
          float2 center = point + float2(anchorWidth == 1 ? 0. : .5, .5);
          float2 visible = 1. - contactAt(center, light, surface, visibility);
          float skyPower = (sun + flash) * visible.x * exp2(-distance(center, float2(37, 27)) * .012);
          float steadyFlame = mix(light.lamp.z, flame, .25);
          float lampPower = steadyFlame * visible.y * exp2(-distance(center, light.lamp.xy) * .054);
          catchLight = eyeReflection(albedo, skyPower * sunlight, lampPower * tint, emitted, blocked);
        }
        edges = (1. - blocked) * edgeLighting(pixel, tag, albedo, light,
                                              skyLight, lampLight, emitted, optics, emission);
      }
      lamp *= 1. - contact.y;
      color *= (1. - .035 * wet) * (1. - shadow) * (1. - min(.16, .38 * blocked));
      color += edges + emittedGI + catchLight;
      color += (.22 * sunbeam + .008 * sun * (1. - contact.x)) * sunlight + .086 * lamp * tint;
      color += (1. - contact.x) * flash * exp2(-distance(point, float2(37,27)) * .018) * float3(.11,.14,.19);
      if ((effects & 4) && light.flags.x > 0) {
        float3 skyBounce = float3(window.read(pixel).rgb) * (sun + flash) * sunlight;
        float3 lampBounce = float3(candle.read(pixel).rgb) * flame * tint;
        color += diffuse * (mix(1.15, .18, light.sky.z) * skyBounce + .32 * lampBounce);
      }
      if (atmosphere && !eye && !luminousLamp) {
        float3 skyRadiance = sunlight * (sun + flash) * (1. - contact.x);
        float3 lampRadiance = lamp * tint;
        float3 bounce = (1. - blocked) * emitted;
        color *= 1. - .074 * shade * light.sky.z * (1. - contact.x);
        if (background) {
          if (effects & 512) {
            float mist = suspendedMist(point, air, light) * (1. - blocked);
            float glow = exp2(-.032 * distance(point, float2(37, 27)));
            color += mist * (.33 * sunbeam * sunlight + .11 * skyRadiance * glow + .13 * lampRadiance + .17 * bounce);
          }
          if ((effects & 8) && air.moving && light.tuning.x > 0.) {
            color += dancingDust(point, air, light, sunbeam * sunlight, lampRadiance, bounce);
          }
          if ((effects & 4096) && air.moving && light.lampTint.w > .5 && flame > 0.) {
            color += flame * (1. - contact.y) * candlePlume(point, air, light, albedo, art, optics, surface);
          }
        } else {
          if (shadeableObject(material)) {
            float response = material == Hard ? .18 : .11;
            color += response * bounce * (.36 + .64 * albedo);
            float falloff = exp2(-.016 * distance(point, float2(37, 27)));
            float3 skyFill = skyRadiance * (.06 * light.celestial.z + .11 * flash + .048 * air.fog);
            float3 tintShift = sunlight - dot(sunlight, float3(.21, .72, .07));
            color += diffuse * falloff * (skyFill + .14 * tintShift * sun * (1. - contact.x));
          }
          if (effects & 2048) {
            color += reflectedLight(point, layer, material, skyRadiance, lampRadiance, bounce, air, light, optics, surface, art);
          }
        }
      } else if (!atmosphere && (effects & 8) && layer == 0 && light.tuning.x > 0.) {
        float2 drift = float2(sin(clock * .71 + point.y * .08) * 1.8 + clock * .54, -clock * 1.12);
        float dust = particle(point - drift, 12., float2(.86), 27., light.tuning.x);
        color += dust * (.046 + .65 * sunbeam + .27 * lamp) * float3(1.,.90,.68);
      }
    }
    if (light.flags.w == 5) return float4(4. * edges, 1.);
    if (light.flags.w == 6) return float4(4. * emittedGI, 1.);
    if ((effects & 16) && !eye) {
      float halo = exp2(-lampDistance * lampDistance * .017);
      float windowDistance = length(max(abs(point - float2(37, 27)) - float2(21,17), 0.));
      bool windowVisible = pane || background;
      float windowGlow = windowVisible ? exp2(-windowDistance * .24) : 0.;
      float lampGlow = flame;
      if (atmosphere) {
        float response = background || material == PrimaryLamp ? 1. : material == Glass ? .47 : 0.;
        lampGlow *= response * (1. - contact.y);
        windowGlow *= 1. - contact.x;
      }
      color += tint * lampGlow * (.12 * halo + .045 * exp2(-lampDistance * .10));
      color += sunlight * (sun + flash) * .046 * windowGlow;
      if (light.flags.x > 0 && (lampDistance < 13. || (windowVisible && windowDistance < 8.))) {
        float3 bloom = 0.;
        uint taps = 4 * light.flags.x;
        for (uint tap = 0; tap < taps; ++tap) {
          float angle = float(tap) * 2.39996;
          float2 coord = point + float2(cos(angle), sin(angle)) * (1. + float(tap) * .65);
          uint2 tapPixel = uint2(clamp(coord, float2(0), float2(179,99)));
          uint tapTag = rawOpticalTag(optics.read(tapPixel));
          if ((tapTag & 7u) == EyeGlint || (atmosphere && tapTag >= 8)) continue;
          float3 sample = art.read(tapPixel).rgb;
          bloom += sample * smoothstep(.78, .98, dot(sample, float3(.21, .72, .07)));
        }
        color += .12 * bloom / float(taps) * (lampGlow * halo * tint + (sun + flash) * windowGlow * sunlight);
      }
    }
    if (atmosphere && !eye && !luminousLamp) color = exposedColor(color, light.sky.z, flash, lamp, pane);
    if (light.flags.w == 1) color = materialColor(tag >= 8 ? 1u : layer, color);
    if (light.flags.w == 2) color = .25 + 3. * (color - albedo);
    return float4(saturate(color), 1.);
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
