export const weather = `
  float saturate(float value) { return clamp(value, 0., 1.); }

  float hashCell(vec2 cell) {
    vec3 bits = fract(cell.xyx * vec3(.1031, .1030, .0973));
    bits += dot(bits, bits.yzx + 33.33);
    return fract((bits.x + bits.y) * bits.z);
  }

  float particle(vec2 pos, float spacing, vec2 radius, float seed, float density) {
    vec2 grid = pos / spacing;
    vec2 cell = floor(grid) + seed;
    float chance = hashCell(cell);
    vec2 center = .22 + .56 * vec2(hashCell(cell + 5.2), hashCell(cell - 13.4));
    vec2 delta = (fract(grid) - center) * spacing / radius;
    return chance < density ? (1.0 - smoothstep(.22, 1.12, length(delta))) : 0.0;
  }

  struct Air {
    float clock;
    float wind;
    float fog;
    float clouds;
    float wet;
    float storm;
    float flash;
    bool moving;
  };

  Air roomAir() {
    float mode = light.celestial.w;
    bool moving = mode == 2. || mode == 3.;
    bool weather = mode < 3.;
    return Air(moving ? light.lamp.w : 0., weather ? light.air.x : 0.,
               weather && enabled(512u) ? light.air.y : 0., weather ? light.air.z : 0.,
               weather ? light.weather.x : 0., weather ? light.weather.y : 0.,
               moving && weather ? light.weather.w : 0., moving);
  }

  float airNoise(vec2 coord) {
    vec2 cell = floor(coord);
    vec2 offset = fract(coord);
    vec2 blend = offset * offset * (3. - 2. * offset);
    return mix(mix(hashCell(cell), hashCell(cell + vec2(1, 0)), blend.x),
               mix(hashCell(cell + vec2(0, 1)), hashCell(cell + 1.), blend.x), blend.y);
  }

  float cloudShade(vec2 point, Air air) {
    if (air.clouds == 0.) return 0.;
    if (int(light.flags.x) == 0) return air.clouds;
    vec2 sky = point - max(0., point.y - 34.) * vec2(light.sky.y, .78);
    sky.x -= 9. * air.wind + 1.2 * air.clock;
    float cloud = airNoise(sky * vec2(.037, .079));
    return air.clouds * (.36 + .64 * smoothstep(.19, .76, cloud));
  }

  vec3 skyTint(vec3 base, Air air) {
    vec3 gold = light.celestial.x < 12. ? vec3(1., .73, .55) : vec3(1., .58, .36);
    vec3 clear = mix(base, gold, light.celestial.z);
    return mix(clear, vec3(.64, .77, 1.), saturate(.52 * air.clouds + .36 * air.wet + air.flash));
  }

  vec3 lunarDisc(vec2 point, vec3 color, float phase, bool bloom) {
    vec2 offset = point - vec2(48, 17);
    float radius = length(offset);
    float terminator = cos(phase * 6.2831853);
    if (radius <= 3.6 || distance(point, vec2(49.5, 16)) <= 3.) {
      ivec2 reference = ivec2(42, point.y);
      vec3 sky = point.y < 17. ? vec3(.083, .11, .23) : vec3(.10, .13, .28);
      if (layerAt(reference) == 2 && texelFetch(art, reference, 0).r < .32) sky = texelFetch(art, reference, 0).rgb;
      float width = sqrt(max(0., 12.96 - offset.y * offset.y));
      float side = phase < .5 ? offset.x : -offset.x;
      float lit = radius <= 3.6 ? smoothstep(-.18, .18, side - terminator * width) : 0.;
      lit *= smoothstep(.0, .08, 1. - terminator);
      vec3 shadow = sky + vec3(.026, .032, .044) * float(radius <= 3.6) * (1. - terminator) * .5;
      color = mix(shadow, vec3(.96, .90, .69) - .08 * radius / 3.6, lit);
    }
    if (bloom) color += vec3(.066, .078, .095) * (1. - terminator) * exp2(-.047 * radius * radius);
    return color;
  }

  vec3 seasonalSky(vec2 point, vec3 color, Air air, bool dark) {
    float season = light.air.w;
    float clock = air.clock;
    if (dark && point.y < 26.) {
      float interval = floor(clock / 83.);
      float seed = hashCell(vec2(interval, 7.));
      float age = clock - interval * 83. - 8. - seed * 64.;
      if (age >= 0. && age < 1.) {
        float slope = .21 + .14 * hashCell(vec2(interval, 19.));
        vec2 delta = point - vec2(57. - age * 36., 11. + 3. * seed + age * 36. * slope);
        float trail = abs(delta.y + delta.x * slope);
        float streak = smoothstep(-1., 0., delta.x) * (1. - smoothstep(0., 8., delta.x));
        color += (1. - smoothstep(.2, .9, trail)) * streak * sin(age * 3.14159) * vec3(.78, .81, .96);
      }
    }
    if (season == 1. && dark && point.y > 28.) {
      vec2 field = point + vec2(1.7 * sin(clock * .75) - air.wind, sin(clock * 1.2));
      float pulse = .5 + .5 * sin(clock * 2.1 + 6.28 * hashCell(floor(field / 14.)));
      float firefly = particle(field, 14., vec2(.90), 46., .62);
      if (enabled(16u)) firefly += .19 * particle(field, 14., vec2(2.8), 46., .62);
      color += vec3(.82, .94, .32) * firefly * pulse;
    } else if (season == 0. && !dark) {
      vec2 field = point - vec2(air.wind * 4. + sin(.9 * clock + .15 * point.y), clock * 1.9);
      color += vec3(.31, .21, .12) * particle(field, 10., vec2(.84), 21., .44);
    } else if (season == 2.) {
      float spin = clock * 1.8 + point.y * .27;
      vec2 field = point - vec2((point.y - 26.) * air.wind * .55 + 2.1 * sin(spin), clock * 5.);
      float leaf = particle(field, 17., vec2(1.6, .72 + .49 * abs(cos(spin))), 33., .52);
      color = mix(color, vec3(.93, .39, .10) * (dark ? .52 : 1.), .89 * leaf);
    }
    return color;
  }

  float strikeX(float height, float seed) {
    float row = height * .37;
    float kink = mix(hashCell(vec2(floor(row), seed)), hashCell(vec2(floor(row) + 1., seed)), fract(row));
    return 36. + 22. * hashCell(vec2(seed, 5.)) + kink * 5. - .39 * height;
  }

  float lightning(vec2 point, float clock) {
    float seed = floor(clock * .053);
    float height = point.y - 10.;
    float delta = abs(point.x - strikeX(height, seed));
    float bolt = 1. - smoothstep(.23, 1.12, delta) + .28 * exp2(-delta * .78);
    for (int fork = 0; fork < 2; ++fork) {
      float start = 6. + 7. * float(fork);
      float age = height - start;
      if (age < 0. || age > 8.) continue;
      float branch = strikeX(start, seed) + (fork == 0 ? .81 : -1.3) * age;
      branch += 1.9 * (hashCell(vec2(floor(age * .67), seed)) - .5);
      bolt += .64 * (1. - smoothstep(.1, 1., abs(point.x - branch))) * (1. - age / 8.);
    }
    return bolt * (1. - smoothstep(16., 23., height));
  }

  vec3 rainOnGlass(vec2 point, vec3 color, Air air, vec3 reflected) {
    float height = point.y < 26. ? point.y - 10. : point.y - 28.;
    float column = floor(point.x / 6.);
    float seed = hashCell(vec2(column, floor(point.y / 26.)));
    float progress = fract(seed + air.clock * (.14 + .12 * seed));
    float head = 21. * progress * progress;
    float track = 1.8 + seed * 2.4 + .36 * sin(height * .8 + seed * 12.);
    float across = point.x - 6. * column - track;
    float behind = head - height;
    float bead = 5. + seed * 7.;
    float merged = smoothstep(-2., .5, head - bead);
    vec2 drop = vec2(across, behind * .72);
    float radius = .76 + .37 * merged;
    float runner = length(drop) - radius;
    float waiting = length(vec2(across - .42, bead - height)) - .74 + merged * 2.;
    float shape = min(runner, waiting) - .16 * saturate(1. - abs(runner - waiting));
    float trail = (1. - smoothstep(.12, .58, abs(across))) * smoothstep(0., 1., behind)
                  * (1. - smoothstep(1., 8., behind));
    float meniscus = 1. - smoothstep(-.23, .34, shape);
    float glint = saturate(.48 - .55 * across + .77 * (runner < waiting ? behind : bead - height));
    color *= 1. - .24 * meniscus - .07 * trail;
    color += (vec3(.32, .38, .45) + reflected) * (meniscus * glint + .19 * trail);
    if (air.moving && height > 12.) {
      float age = fract(seed + air.clock * (1.1 + seed));
      vec2 spray = vec2(abs(across - age * air.wind) - 2.1 * age, 16. - height - 9. * age * (1. - age));
      color += vec3(.36, .42, .5) * (1. - smoothstep(.1, .85, length(spray))) * (1. - age);
    }
    return color;
  }

  vec3 precipitationField(vec2 point, vec3 color, Air air, vec3 reflected) {
    bool snow = light.weather.z > .5;
    float clock = air.clock;
    float gust = air.wind * (snow ? 1.13 : .62);
    float amount = 0.;
    int layers = 1 + int(light.flags.x);
    for (int layer = 0; layer < layers; ++layer) {
      float depth = float(layer) * .5;
      vec2 field = point;
      field.x -= gust * (point.y - 24. + depth * 6.);
      field.y -= clock * (snow ? 5. : 32.) * (1. + depth);
      vec2 radius = vec2(.5 + .18 * depth, 1.55 + .79 * depth);
      if (snow) {
        field.x += (1.6 + depth) * sin(.94 * clock + .17 * point.y + 4.7 * depth);
        field.y += 1.2 * cos(.21 * point.x + clock + 2.4 * depth);
        radius = vec2(.68 + .42 * depth);
      }
      float density = (.57 + .4 * air.storm) * (1. - .35 * depth);
      amount += (.53 + .34 * depth) * particle(field, 7. + depth, radius, 13. + 16. * depth, density);
    }
    if (snow) {
      float sill = point.y < 26. ? 26. : 44.;
      float drift = airNoise(vec2(point.x * .18, sill));
      float bank = (.4 + 1.85 * drift + .96 * air.storm) * air.wet;
      amount += .86 * smoothstep(-.5, .45, point.y + bank - sill);
      if (air.storm > 0.) {
        float curtain = airNoise(vec2((point.x - 13. * air.wind) * .068, point.y * .14 - clock * .77));
        amount += air.storm * (.11 + .42 * curtain * abs(air.wind));
      }
    } else if (int(light.flags.x) > 0) {
      color = rainOnGlass(point, color, air, reflected);
    }
    vec3 ice = mix(vec3(.66, .76, .94), vec3(.93, .97, 1.), light.sky.z);
    return mix(color, ice, saturate(amount * (snow ? 1. : .64)));
  }

  vec3 windowWeather(vec2 point, vec3 color, Air air, float shade, float flame) {
    ivec2 crescent = ivec2(45, 17);
    if (layerAt(crescent) != 2) crescent = ivec2(48, 19);
    vec3 painted = texelFetch(art, crescent, 0).rgb;
    bool night = layerAt(crescent) == 2 ? painted.r > painted.b && painted.r > .38 : light.sky.z < .1;
    if (night) color = lunarDisc(point, color, light.celestial.y, enabled(16u));
    float horizon = smoothstep(10., 36., point.y);
    color += light.celestial.z * horizon * vec3(.13, .043, .006);
    color *= 1. - (.21 * shade + .12 * air.wet + .12 * air.storm) * vec3(1., .91, .72);
    vec3 mist = mix(vec3(.28, .36, .54), vec3(.72, .79, .86), light.sky.z);
    float bank = air.fog;
    if (bank > 0.) bank *= .67 + .62 * airNoise(vec2(.08 * point.x - .12 * air.clock - air.wind, .23 * point.y));
    color = mix(color, mist, bank * (.12 + .42 * horizon) + .15 * shade);
    if (light.celestial.w == 2. && enabled(1024u) && air.wet < 1.) {
      color = mix(color, seasonalSky(point, color, air, night), 1. - air.wet);
    }
    if (air.flash > .02) color += vec3(.77, .85, 1.) * air.flash * (.37 + lightning(point, air.clock));
    vec3 reflection = vec3(0.);
    if (enabled(2048u)) {
      vec2 offset = point - (vec2(37, 27) + (light.lamp.xy - vec2(90, 50)) * .235);
      float glare = exp2(-dot(offset, offset) * .053);
      float edge = abs(fract((point.x + .48 * point.y) / 19.) - .5);
      reflection = flame * light.lampTint.rgb * (.044 + .31 * glare);
      color += (.31 + air.wet * .25) * reflection + .045 * (1. - smoothstep(.02, .12, edge));
    }
    if (air.wet > 0.) color = mix(color, precipitationField(point, color, air, reflection), air.wet);
    return color;
  }
`

export const atmosphere = `

  const float backDepth = 46.;
  const float frontDepth = 102.;

  float volumeDepth(int layer, float row) {
    if (layer == 0) return mix(backDepth, row, smoothstep(62., 78., row));
    if (layer == 3) return light.lamp.y + light.tuning.y;
    if (layer >= 144) return row;
    if (layer >= 128) return backDepth - casterDepth(layer);
    return max(backDepth, casterDepth(layer));
  }

  ivec2 volumeLayers(vec2 point) {
    ivec2 pixel = ivec2(clamp(point, vec2(0), vec2(179, 99)));
    return ivec2(round(texelFetch(surface, pixel, 0).rg * 255.));
  }

  float volumeBlock(int layer, float row, float depth, float width, bool local) {
    if (layer == 0 || layer == 2 || (local && layer == 3)) return 0.;
    float offset = abs(volumeDepth(layer, row) - depth);
    return 1. - smoothstep(.45 * width, 1.3 * width, offset);
  }

  float volumeVisibility(vec2 point, float depth, vec2 source, float sourceDepth, int taps, bool local) {
    float stride = 1. / float(taps);
    float width = 1.6 + .55 * abs(depth - sourceDepth) * stride;
    float loss = 0.;
    for (int index = 0; index < taps; ++index) {
      float fraction = (float(index) + .5) * stride;
      vec2 hit = mix(point, source, fraction);
      float plane = mix(depth, sourceDepth, fraction);
      ivec2 layers = volumeLayers(hit);
      loss = max(loss, volumeBlock(layers.x, hit.y, plane, width, local));
      loss = max(loss, volumeBlock(layers.y, hit.y, plane, width, local));
      if (loss >= .99) break;
    }
    return 1. - .91 * loss;
  }

  float volumePane(vec2 point) {
    vec2 offset = abs(point - vec2(37, 27));
    vec2 bars = smoothstep(1., 4., offset) * (1. - smoothstep(vec2(17, 13), vec2(21, 17), offset));
    ivec2 layers = volumeLayers(point);
    return layers.x == 2 || layers.y == 2 ? bars.x * bars.y : 0.;
  }

  float volumePhase(float cosine) {
    float lobe = 1. - .46 * cosine;
    return .7884 / (lobe * lobe);
  }

  float volumeDust(vec2 point, float depth, float seed, Air air) {
    float phase = air.clock * (.54 + .35 * depth) + seed;
    vec2 drift = vec2(air.wind * (1.8 + depth) + sin(phase + point.y * .11) * 1.66,
                      cos(phase * 1.24 + point.x * .12) * 1.32);
    drift += air.clock * vec2(.41 + .31 * depth, -.83 - .68 * depth);
    float grain = particle(point - drift, 11. + 6. * depth, vec2(.53 + .42 * depth), seed, light.tuning.x);
    return grain * (.65 + .35 * sin(phase * 2.7 + dot(point, vec2(.26, .11))));
  }

  vec4 roomVolume(vec2 point, int layer, vec3 sky, vec3 lamp, vec3 decor, vec2 contact, Air air) {
    bool shaftsOn = enabled(2u);
    bool mistOn = enabled(512u);
    bool dustOn = enabled(8u) && air.moving && light.tuning.x > 0. && layer != 1 && layer != 3;
    if (!shaftsOn && !mistOn && !dustOn) return vec4(0., 0., 0., 1.);
    int tier = int(light.flags.x);
    int slices = tier == 2 ? 8 : tier == 1 ? 5 : 3;
    int taps = 1 + 2 * tier;
    float span = (frontDepth - backDepth) / float(slices);
    float stop = volumeDepth(layer, point.y);
    float coverage = layer == 0 ? 1. : layer == 1 || layer == 3 ? .22 : .54;
    vec2 slope = vec2(light.sky.y, 1.);
    float enter = point.y - 44.;
    float leave = point.y - 10.;
    if (abs(slope.x) > .0001) {
      vec2 edges = (point.x - vec2(16, 58)) / slope.x;
      enter = max(enter, min(edges.x, edges.y));
      leave = min(leave, max(edges.x, edges.y));
    }
    float projection = 1.45;
    float skyPhase = volumePhase(inversesqrt(1. + projection * projection * dot(slope, slope)));
    vec3 skylight = sky * exp2(-.032 * distance(point, vec2(37, 27)));
    float lampDepth = light.lamp.y + light.tuning.y;
    float lampWidth = 15. + max(0., light.rearWall.y);
    float beam = abs(light.rearWall.z);
    vec2 lampDelta = point - light.lamp.xy;
    float lampRange2 = dot(lampDelta, lampDelta) + lampWidth * lampWidth;
    vec3 lamplight = lamp * lampField(point);
    bool localOn = any(greaterThan(lamplight, vec3(.008))) && (mistOn || dustOn || (shaftsOn && beam > 0.));
    vec2 drift = vec2(.73 * air.clock + 3.4 * air.wind, -.32 * air.clock);
    vec2 field = (point - drift) * vec2(.047, .081);
    float detail = tier == 0 ? .5 : airNoise(field * 2.45 + drift * .052);
    float extinction = coverage * (.112 + .145 * air.fog) / (frontDepth - backDepth);
    float through = 1.;
    vec3 radiance = vec3(0.);
    for (int index = 0; index < slices; ++index) {
      float front = frontDepth - float(index) * span;
      if (front <= stop) break;
      float back = max(stop, front - span);
      float depth = .5 * (front + back);
      float path = depth - stop;
      vec2 visible = 1. - contact * exp2(-.094 * path);
      float density = tier == 0 ? 1. : .35 + .89 * airNoise(field + depth * vec2(.041, -.027)) + .41 * detail;
      float transmission = exp2(-extinction * density * (front - back));
      vec3 ambient = .29 * skylight * visible.x + 1.35 * decor * exp2(-.044 * path);
      vec3 direct = vec3(0.);
      float start = max(enter, (back - backDepth) * projection);
      float end = min(leave, (front - backDepth) * projection);
      if ((shaftsOn || dustOn) && end > start) {
        float travel = .5 * (start + end);
        vec2 source = point - slope * travel;
        vec2 spread = slope * (.25 * (end - start));
        float pane = tier == 0 ? volumePane(source) : .5 * (volumePane(source - spread) + volumePane(source + spread));
        if (pane > 0.) {
          float shadow = volumeVisibility(point, backDepth + travel / projection, source, backDepth, taps, false);
          float aperture = pane * (end - start) / ((front - back) * projection);
          float shaft = airNoise(vec2(.19 * (point.x - slope.x * point.y), .032 * air.clock));
          direct = sky * ((4.5 + 5.5 * shaft) * skyPhase * aperture * visible.x * shadow * exp2(-.011 * travel));
        }
      }
      if (localOn) {
        float offset = depth - lampDepth;
        float falloff = lampWidth * lampWidth / (lampWidth * lampWidth + offset * offset);
        float phase = volumePhase(offset * inversesqrt(lampRange2 + offset * offset));
        float shadow = volumeVisibility(point, depth, light.lamp.xy, lampDepth, taps, true);
        vec3 localLight = lamplight * (falloff * phase * visible.y * shadow);
        ambient += 5.2 * localLight;
        direct += 1.65 * beam * localLight;
      }
      vec3 scatter = (mistOn ? ambient : vec3(0.)) + (shaftsOn ? direct : vec3(0.));
      radiance += through * (1. - transmission) * scatter;
      if (dustOn && index % 3 == 1 && front - .5 * span > stop) {
        float fraction = (front - .5 * span - backDepth) / (frontDepth - backDepth);
        float dust = volumeDust(point, fraction, 27. + 4. * float(index), air);
        radiance += through * coverage * dust * (.44 * ambient + .19 * direct) * vec3(1., .93, .81);
      }
      through *= transmission;
    }
    return vec4(max(radiance, vec3(0.)), mistOn ? through : 1.);
  }

  vec3 candlePlume(vec2 point, Air air, vec3 albedo) {
    float rise = light.lamp.y - point.y;
    float lateral = point.x - light.lamp.x;
    if (rise < 1. || rise > 23. || abs(lateral) > 11.) return vec3(0.);
    float age = air.clock * 1.77 - rise * .45;
    float curl = .10 * rise * (sin(age) + .55 * sin(.6 * age + 3.)) + air.wind * .23 * rise;
    float offset = lateral - curl;
    float envelope = smoothstep(1., 6., rise) * (1. - smoothstep(7., 23., rise));
    float smoke = exp2(-offset * offset / (.49 + .26 * rise)) * envelope * (.68 + .32 * cos(age));
    vec3 tint = light.lampTint.rgb;
    vec3 plume = smoke * mix(.12 * tint, vec3(.065, .059, .068), rise / 23.);
    if (int(light.flags.x) > 1 && abs(offset) < 3. && rise < 12.) {
      float wave = sin(age * 2.6 + offset * .66);
      ivec2 tap = ivec2(clamp(point + vec2(sign(wave), 0.), vec2(0), vec2(179, 99)));
      if (layerAt(tap) == 0 && opticalMaterial(opticalAt(tap)) == Backdrop) {
        plume += (texelFetch(art, tap, 0).rgb - albedo) * (.39 * abs(wave) * envelope);
      }
    }
    float spark = fract(.24 * air.clock);
    vec2 delta = vec2(offset - 1.55 * sin(age), rise - 2. - 13. * spark);
    plume += .78 * tint * (1. - smoothstep(.15, .89, length(delta))) * (1. - spark);
    return plume;
  }

  vec3 exposedColor(vec3 color, float daylight, float flash, float lamp, bool pane) {
    float exposure = 1. - .055 * flash - .033 * daylight * daylight;
    if (!pane) exposure += .019 * lamp * (1. - daylight);
    color *= exposure;
    float peak = max(color.r, max(color.g, color.b));
    float excess = max(0., peak - .84);
    if (excess == 0.) return color;
    return color * ((.84 + .16 * excess / (.16 + excess)) / peak);
  }
`
