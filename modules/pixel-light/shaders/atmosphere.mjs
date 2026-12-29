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

  vec3 precipitation(vec2 point, vec3 color) {
    float wet = light.weather.x, storm = light.weather.y;
    if (wet <= 0.) return color;
    bool snow = light.weather.z > .5;
    float clock = light.lamp.w;
    float gust = sin(clock * .73) + .45 * sin(clock * 1.67);
    vec2 fall = vec2(-.8 - 7.0 * storm, snow ? 6.0 : 31.0);
    vec2 field = point - clock * fall;
    field.x += gust * (snow ? 1.7 : .35) + point.y * (.14 + .38 * storm);
    float amount = particle(field, 7., snow ? vec2(.84) : vec2(.58, 1.8), 3., .54 + .44 * storm);
    if (int(light.flags.x) > 0) {
      amount += .66 * particle(point - clock * fall * 1.47 + vec2(gust, 0), 5.,
                                snow ? vec2(.72) : vec2(.58, 1.25), 19., .27 + .55 * storm);
      if (!snow) {
        float drops = particle(point - vec2(0, clock * .72), 8., vec2(.86, 1.2), 51., .68);
        color += drops * wet * vec3(.16, .19, .23);
      }
    }
    color *= 1.0 - wet * (.08 + .09 * storm);
    return mix(color, vec3(.87, .93, 1.), saturate(amount * wet * (snow ? .84 : .57) + .13 * storm));
  }

  float shafts(vec2 point) {
    if (point.y < 11. || point.x > 130.) return 0.;
    float sum = 0.;
    int steps = 3 + 3 * int(light.flags.x);
    for (int step = 0; step < steps; ++step) {
      float depth = (float(step) + .5) / float(steps);
      vec2 projected = point - vec2(light.sky.y, 1.) * depth * 76.;
      vec2 offset = abs(projected - vec2(37, 27));
      vec2 transmission = smoothstep(.7, 2.8, offset) * (1. - smoothstep(vec2(18, 15), vec2(22, 18), offset));
      sum += transmission.x * transmission.y * (1. - .62 * depth);
    }
    return sum / float(steps);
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

  float scatteredShafts(vec2 point) {
    vec2 slope = vec2(light.sky.y, 1.);
    float nearDepth = max(0., point.y - 44.);
    float farDepth = min(80., point.y - 10.);
    if (farDepth <= nearDepth || point.x - slope.x * farDepth > 58. || point.x - slope.x * nearDepth < 16.) return 0.;
    int steps = 4 + 3 * int(light.flags.x);
    float stride = (farDepth - nearDepth) / float(steps);
    float integral = 0.;
    for (int index = 0; index < steps; ++index) {
      float depth = nearDepth + (float(index) + .5) * stride;
      vec2 source = point - slope * depth;
      vec2 aperture = abs(source - vec2(37, 27));
      if (aperture.x >= 21. || layerAt(ivec2(source)) != 2) continue;
      vec2 lightLeak = smoothstep(.7, 3.6, aperture) * (1. - smoothstep(vec2(17, 13), vec2(21, 17), aperture));
      integral += lightLeak.x * lightLeak.y * exp2(-.014 * depth);
    }
    if (integral == 0.) return 0.;
    float transmission = 1.;
    float step = int(light.flags.x) == 2 ? 3. : 5.;
    for (float depth = 1.; depth < nearDepth; depth += step) {
      int layer = layerAt(ivec2(point - slope * depth));
      if (layer == 0 || layer == 2) continue;
      float height = point.y - depth;
      float shade = layer >= 128 && layer < 144 ? .22 : .87;
      if (layer >= 4 && layer < 128) shade *= smoothstep(0., 9., casterDepth(layer) - height);
      transmission = min(transmission, 1. - shade);
      if (transmission < .15) break;
    }
    float floorWeight = smoothstep(60., 68., point.y);
    vec2 projected = point - slope * (point.y - 29. + (point.y - 75.) * .46);
    vec2 pane = abs(projected - vec2(37, 27));
    float imprint = 0.;
    if (floorWeight > 0. && pane.x < 21. && layerAt(ivec2(projected)) == 2) {
      vec2 bars = smoothstep(1., 4., pane) * (1. - smoothstep(vec2(17, 13), vec2(21, 17), pane));
      imprint = bars.x * bars.y;
    }
    return transmission * (integral * stride / 60. + .24 * floorWeight * imprint);
  }

  float suspendedMist(vec2 point, Air air) {
    vec2 breeze = vec2(air.clock * .84 + air.wind * 3.4, -.38 * air.clock);
    vec2 field = (point - breeze) * vec2(.049, .092);
    float density = airNoise(field);
    if (int(light.flags.x) > 1) density = .67 * density + .33 * airNoise(field * 2.1 + breeze * .06);
    float depth = 1. - .74 * smoothstep(52., 98., point.y);
    return depth * (.18 + .82 * air.fog) * (.28 + .72 * density);
  }

  vec3 dancingDust(vec2 point, Air air, vec3 sky, vec3 lamp, vec3 emitted) {
    vec3 radiance = .87 * sky + .45 * lamp + .41 * emitted;
    float brightness = max(max(radiance.r, radiance.g), radiance.b);
    if (brightness < .008) return vec3(0.);
    float grains = 0.;
    for (int layer = 0; layer < int(light.flags.x); ++layer) {
      float depth = float(layer);
      float phase = air.clock * (.58 + depth * .22) + depth * 5.;
      vec2 drift = vec2(air.wind * (1.8 + depth) + sin(phase + point.y * .11) * 1.66,
                            cos(phase * 1.24 + point.x * .12) * 1.32);
      drift += air.clock * vec2(.41 + .22 * depth, -.83 - .45 * depth);
      float grain = particle(point - drift, 12. + 4. * depth, vec2(.76 + .19 * depth), 27. + depth * 12., light.tuning.x);
      grains += grain * (.65 + .35 * sin(phase * 2.7 + dot(point, vec2(.26, .11))));
    }
    return grains * (.026 + radiance) * vec3(1., .93, .81);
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

  vec3 reflectedLight(vec2 point, int layer, int material, vec3 sky, vec3 lamp,
                        vec3 emitted, Air air) {
    if (material != Glass && material != Hard) return vec3(0.);
    bool sill = layer == 134 && point.y >= 44. && point.y < 47. && point.x >= 12. && point.x < 62.;
    if (!sill && material != Glass) return vec3(0.);
    float ripple = airNoise(vec2(point.x * .31, point.y + .78 * air.clock));
    if (sill) {
      float streak = (.27 + .73 * ripple) * (47. - point.y) * .33;
      return air.wet * streak * (.22 * sky + .21 * lamp + .064 * vec3(.52, .68, 1.));
    }
    if (layer == 0 && point.y >= 62.) {
      float wave = sin(point.y * 2.4 + air.clock + .22 * point.x);
      vec2 reflection = vec2(point.x + 2.3 * wave + 4. * (ripple - .5), 105. - point.y + ripple);
      vec3 glimmer = .12 * emitted;
      ivec2 tap = clamp(ivec2(reflection), ivec2(0), size - 1);
      if (layerAt(tap) == 2) glimmer += .16 * (sky + .42 * texelFetch(art, tap, 0).rgb);
      float lateral = reflection.x - light.lamp.x;
      float falloff = smoothstep(-3., 2., point.y - light.lamp.y - light.tuning.y);
      glimmer += 1.32 * lamp * falloff * exp2(-.042 * lateral * lateral);
      return glimmer * (.24 + .76 * ripple) * (.77 + .23 * wave);
    }
    ivec2 above = ivec2(point - vec2(1, 1));
    float fresnel = opticalMaterial(opticalAt(above)) == Glass ? .15 * ripple : 1.;
    return fresnel * (.11 * sky + .19 * lamp + .23 * emitted);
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
