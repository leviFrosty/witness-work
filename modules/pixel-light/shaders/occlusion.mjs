export const occlusion = `
  const int shadowRows = 40;
  const vec2 emitterDisk[9] = vec2[9](
    vec2(0.), vec2(.52, .22), vec2(-.52, -.22), vec2(-.22, .52), vec2(.22, -.52),
    vec2(.85, -.36), vec2(-.85, .36), vec2(.36, .85), vec2(-.36, -.85)
  );

  bool castsAt(int material, float depth) {
    return (material == 1 || material >= 4) && casterDepth(material) == depth;
  }

  float blockerDistance(vec3 origin, vec3 slope, float limit) {
    float depth = fract(origin.z) == 0. ? 1. : .5;
    for (int index = 0; index < shadowRows; ++index, depth += 1.) {
      if (depth >= limit) break;
      vec3 hit = origin + slope * depth;
      if (any(lessThan(hit.xy, vec2(0))) || any(greaterThanEqual(hit.xy, vec2(size)))) break;
      ivec2 pixel = ivec2(hit.xy);
      int underlay = byteValue(texelFetch(surface, pixel, 0).g);
      if (castsAt(layerAt(pixel), hit.z) || castsAt(underlay, hit.z)) return depth;
    }
    return limit;
  }

  float directLoss(vec3 origin, float baseline, bool candle) {
    bool wall = origin.z <= 0.;
    float range = float(shadowRows);
    float limit = wall ? 15.5 + origin.z : range;
    float upright = smoothstep(0., 8., origin.z - origin.y);
    float spread = wall ? .085 : mix(.18, .095, upright);
    vec2 fromFloor = vec2(-light.sky.y * 2.45, -4.5);
    vec2 fromUpright = vec2(-light.sky.y, -1.);
    vec3 direction = vec3(mix(fromFloor, fromUpright, upright), -1.);
    if (wall) direction.xy = vec2(-light.sky.y * .43, -.58);
    if (candle) {
      vec2 delta = light.lamp.xy - origin.xy;
      if (wall) {
        direction.xy = .68 * delta / max(1., length(delta));
        spread = .68 * light.rearWall.y / max(8., length(delta));
      } else {
        float toLamp = light.lamp.y + light.tuning.y - origin.z;
        spread = light.rearWall.y / max(4., abs(toLamp));
        limit = min(limit, abs(toLamp));
        direction.z = sign(toLamp);
        float slope = clamp(delta.x / max(12., light.sky.w - light.lamp.y), -2.35, 2.35);
        vec2 floorSlope = vec2(slope, -3.5 + direction.z);
        direction.xy = mix(floorSlope, delta / max(4., abs(toLamp)), upright);
      }
    }
    float toSupport = (baseline - origin.z) * direction.z;
    if (toSupport > 0.) limit = min(limit, toSupport - .001);
    if (limit <= .5) return 0.;
    int count = light.flags.x == 0u || spread <= 0. ? 1 : light.flags.x == 1u ? 5 : 9;
    float loss = 0.;
    for (int tap = 0; tap < count; ++tap) {
      vec3 slope = direction + vec3(emitterDisk[tap] * spread, 0.);
      float depth = blockerDistance(origin, slope, limit);
      if (depth >= limit) continue;
      float opacity = wall ? .48 * exp2(-depth * .12)
                           : mix(exp2(-depth * .25), exp2(-depth * .045), .36);
      loss += opacity * (1. - smoothstep(.8 * range, range, depth));
    }
    return loss / float(count);
  }

  vec2 shadowAt(ivec2 pixel, int layer) {
    if (!enabled(1u) || layer == 2 || layer == 3) return vec2(0.);
    vec2 point = vec2(pixel) + .5;
    float baseline = layer == 0 ? (point.y < 62. ? 0. : point.y) : casterDepth(layer);
    vec3 origin = vec3(point + .0005, layer >= 144 ? point.y : baseline);
    float sky = directLoss(origin, baseline, false);
    float lamp = light.lamp.z > 0. ? directLoss(origin, baseline, true) : 0.;
    if (baseline <= 0. && light.rearWall.x > 0. && light.lamp.z > 0.) {
      vec3 wall = vec3(origin.xy, light.rearWall.x);
      lamp = max(lamp, .55 * directLoss(wall, light.rearWall.x, true));
    }
    return vec2(sky, lamp);
  }

  const ivec2 azimuths[16] = ivec2[16](
    ivec2(2,0), ivec2(0,2), ivec2(-2,0), ivec2(0,-2),
    ivec2(2,2), ivec2(-2,2), ivec2(2,-2), ivec2(-2,-2),
    ivec2(2,1), ivec2(1,2), ivec2(-2,1), ivec2(-1,2),
    ivec2(2,-1), ivec2(1,-2), ivec2(-2,-1), ivec2(-1,-2)
  );

  float contactWeight(int first, int second) {
    if (first == second || first == 3 || second == 3) return 1.;
    float front = first == 0 ? 0. : casterDepth(first);
    float back = second == 0 ? 0. : casterDepth(second);
    return 1. - smoothstep(2., 12., abs(front - back));
  }

  float ambientOcclusion(ivec2 pixel, int support) {
    if (!enabled(32u)) return 0.;
    int center = byteValue(texelFetch(relief, pixel, 0).r);
    int plane = center & 112;
    int tag = opticalTag(opticalAt(pixel));
    int material = tag & 7;
    bool object = shadeableObject(material);
    bool ground = (center & 128) == 0;
    if (!ground && !object) return 0.;
    int radius = 2 + 2 * int(light.flags.x);
    int count = radius == 6 ? 16 : radius == 4 ? 8 : 4;
    int contactRadius = radius == 2 ? 1 : 2;
    float blocked = 0.;
    for (int ray = 0; ray < count; ++ray) {
      float horizon = 0.;
      bool touching = object;
      ivec2 direction = azimuths[ray];
      for (int stride = 1; stride <= (ground ? radius : contactRadius); ++stride) {
        ivec2 delta = (direction * stride + sign(direction)) / 2;
        ivec2 tap = pixel + delta;
        if (!inside(tap)) break;
        int neighbor = byteValue(texelFetch(relief, tap, 0).r);
        if (touching && stride <= contactRadius) {
          int adjacent = opticalTag(opticalAt(tap));
          int other = adjacent & 7;
          int adjacentSupport = layerAt(tap);
          if (adjacent != tag || adjacentSupport != support || (material == Hard && (neighbor & 15) > (center & 15) + 3)) {
            if (shadeableObject(other)) {
              float density = other == Hard || other == PrimaryLamp ? .62 : .44;
              horizon = max(horizon, density * contactWeight(support, adjacentSupport) / dot(vec2(delta), vec2(delta)));
            }
            touching = false;
          }
        }
        if (!ground) {
          if (!touching) break;
          continue;
        }
        bool corner = (center == 1 && neighbor == 16) || (center == 16 && neighbor == 1);
        if (!corner && (neighbor & 112) != plane) break;
        float rise = corner ? 4. : float(neighbor & 15) - float(center & 15);
        if (rise > 0.) {
          bool horizontal = plane == 16 || plane == 32;
          vec2 run = vec2(delta) * (horizontal ? vec2(1., .85) : vec2(1.));
          float distance2 = dot(run, run);
          float height2 = rise * (.55 * rise + .55);
          float grounding = horizontal && (neighbor & 128) != 0 ? smoothstep(1., 8., rise) : 0.;
          float falloff = 1. / (1. + mix(.15, .085, grounding) * distance2);
          horizon = max(horizon, falloff * height2 / (height2 + distance2));
        }
        if (corner) break;
      }
      float skyWeight = 1. + dot(normalize(vec2(direction)), vec2(-.35, -.45));
      blocked += skyWeight * horizon;
    }
    return min(.85, 1.18 * blocked / float(count));
  }

  float furnitureTangent(ivec2 pixel) {
    int across = int(layerAt(max(pixel - ivec2(1,0), ivec2(0))) >= 4)
               + int(layerAt(min(pixel + ivec2(1,0), size - 1)) >= 4);
    int down = int(layerAt(max(pixel - ivec2(0,1), ivec2(0))) >= 4)
             + int(layerAt(min(pixel + ivec2(0,1), size - 1)) >= 4);
    return .5 + .5 * sign(float(across - down));
  }

  void main() {
    ivec2 pixel = ivec2(uv * vec2(size));
    int layer = layerAt(pixel);
    float tangent = indirect() && layer >= 4 ? furnitureTangent(pixel) : .5;
    result = vec4(shadowAt(pixel, layer), ambientOcclusion(pixel, layer), tangent);
  }
`
