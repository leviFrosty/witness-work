import Metal

final class RoomTransport {
  private struct LampGeometry: Equatable {
    let origin: SIMD2<Float>
    let height: Float
    let sourceRadius: Float
    let beam: Float
    let baseline: Float
    let rearWall: Float
  }

  private struct Inputs {
    let lamp: LampGeometry?
    let slope: Float
    let quality: UInt32
    let contacts: Bool
    let traced: Bool
  }

  private var previous: Inputs?
  private var emissionQuality: UInt32?
  private let secondBounce: Bool
  private let incident: MTLTexture
  private let albedo: MTLTexture
  private let directions: MTLTexture
  private lazy var firstCandle = Self.lightField(device: incident.device)
  let window: MTLTexture
  let candle: MTLTexture
  let emission: MTLTexture

  private static func lightField(device: MTLDevice) -> MTLTexture? {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: 180, height: 100, mipmapped: false)
    descriptor.usage = [.shaderRead, .shaderWrite]
    descriptor.storageMode = .private
    return device.makeTexture(descriptor: descriptor)
  }

  init?(device: MTLDevice, secondBounce: Bool = true) {
    guard let incident = Self.lightField(device: device),
          let albedo = Self.lightField(device: device),
          let window = Self.lightField(device: device),
          let candle = Self.lightField(device: device),
          let emission = Self.lightField(device: device) else { return nil }
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: incident.width, height: incident.height, mipmapped: false)
    descriptor.usage = [.shaderRead, .shaderWrite]
    descriptor.storageMode = .private
    descriptor.textureType = .type2DArray
    descriptor.arrayLength = 2 * RoomTransport.maxDirections
    guard let directions = device.makeTexture(descriptor: descriptor) else { return nil }
    self.secondBounce = secondBounce
    self.incident = incident
    self.albedo = albedo
    self.directions = directions
    self.window = window
    self.candle = candle
    self.emission = emission
  }

  func invalidate() {
    previous = nil
    invalidateEmission()
  }

  func invalidateEmission() {
    emissionQuality = nil
  }

  static func reflectanceChanged(_ previous: Data, _ next: Data, mask: Data) -> Bool {
    guard previous.count == next.count else { return true }
    return previous.withUnsafeBytes { before in
      next.withUnsafeBytes { after in
        mask.withUnsafeBytes { (layers: UnsafeRawBufferPointer) in
          let old = before.bindMemory(to: SIMD4<UInt8>.self)
          let new = after.bindMemory(to: SIMD4<UInt8>.self)
          for index in old.indices where old[index] != new[index] && layers[index] != 2 {
            return true
          }
          return false
        }
      }
    }
  }

  func update(_ light: RoomUniforms, pipeline: RoomPipelines, command: MTLCommandBuffer,
              art: MTLTexture, surface: MTLTexture, visibility: MTLTexture,
              optics: MTLTexture) -> Bool {
    guard light.flags.x > 0, light.flags.y & 4 != 0 else { return true }
    let contacts = light.flags.y & 1 != 0
    let lamp = light.lamp.z > 0 ? LampGeometry(
      origin: SIMD2(light.lamp.x, light.lamp.y), height: light.tuning.y, sourceRadius: light.sourceRadius,
      beam: light.beam, baseline: light.sky.w, rearWall: light.rearWall) : nil
    let inputs = Inputs(lamp: lamp, slope: light.sky.y, quality: light.flags.x,
                        contacts: contacts, traced: contacts && light.flags.z != 0)
    let rebuild = previous?.quality != inputs.quality || previous?.contacts != contacts || previous?.traced != inputs.traced
    let solveWindow = rebuild || previous?.slope != inputs.slope
    let solveLamp = rebuild || previous?.lamp != lamp
    let solveEmission = light.flags.y & 256 != 0 && emissionQuality != inputs.quality
    if !solveWindow && !solveLamp && !solveEmission { return true }
    guard let compute = command.makeComputeCommandEncoder() else { return false }
    let grid = MTLSize(width: incident.width, height: incident.height, depth: 1)
    let tile = MTLSize(width: 8, height: 8, depth: 1)
    let count = UInt32(inputs.quality == 2 ? Self.maxDirections : Self.maxDirections / 2)
    let lines = MTLSize(width: grid.width + grid.height, height: Int(count), depth: 1)
    let group = MTLSize(width: 32, height: 1, depth: 1)
    if solveWindow || solveLamp {
      var pass = SIMD4<UInt32>(count, solveWindow ? 1 : 0, solveLamp ? 1 : 0, 0)
      var uniforms = light
      compute.setComputePipelineState(pipeline.illuminate)
      compute.setBytes(&pass, length: MemoryLayout.size(ofValue: pass), index: 0)
      compute.setBytes(&uniforms, length: MemoryLayout<RoomUniforms>.stride, index: 1)
      compute.setTexture(surface, index: 0)
      compute.setTexture(visibility, index: 1)
      compute.setTexture(incident, index: 2)
      compute.setTexture(art, index: 3)
      compute.setTexture(albedo, index: 4)
      compute.dispatchThreads(grid, threadsPerThreadgroup: tile)

      compute.setComputePipelineState(pipeline.sweep)
      compute.setTexture(albedo, index: 0)
      compute.setTexture(incident, index: 1)
      compute.setTexture(directions, index: 2)
      compute.dispatchThreads(lines, threadsPerThreadgroup: group)

      let reflectedLamp = inputs.quality == 2 && secondBounce ? firstCandle : nil
      compute.setComputePipelineState(pipeline.integrate)
      compute.setTexture(directions, index: 0)
      compute.setTexture(reflectedLamp == nil ? window : incident, index: 1)
      compute.setTexture(reflectedLamp ?? candle, index: 2)
      compute.dispatchThreads(grid, threadsPerThreadgroup: tile)

      if let reflectedLamp {
        pass.x = count / 2
        compute.setComputePipelineState(pipeline.sweepDiffuse)
        compute.setBytes(&pass, length: MemoryLayout.size(ofValue: pass), index: 0)
        compute.setTexture(albedo, index: 0)
        compute.setTexture(surface, index: 1)
        compute.setTexture(incident, index: 2)
        compute.setTexture(reflectedLamp, index: 3)
        compute.setTexture(directions, index: 4)
        compute.dispatchThreads(MTLSize(width: lines.width, height: Int(pass.x), depth: 1), threadsPerThreadgroup: group)

        compute.setComputePipelineState(pipeline.accumulateDiffuse)
        compute.setTexture(directions, index: 0)
        compute.setTexture(window, index: 1)
        compute.setTexture(candle, index: 2)
        compute.setTexture(incident, index: 3)
        compute.setTexture(reflectedLamp, index: 4)
        compute.dispatchThreads(grid, threadsPerThreadgroup: tile)
      }
    }
    if solveEmission {
      for bounce in 0...1 {
        var pass = SIMD2(bounce == 0 ? 2 * count : count, UInt32(bounce))
        let source = bounce == 0 ? optics : incident
        compute.setComputePipelineState(pipeline.sweepEmission)
        compute.setBytes(&pass, length: MemoryLayout.size(ofValue: pass), index: 0)
        compute.setTexture(source, index: 0)
        compute.setTexture(surface, index: 1)
        compute.setTexture(albedo, index: 2)
        compute.setTexture(directions, index: 3)
        compute.dispatchThreads(MTLSize(width: lines.width, height: Int(pass.x), depth: 1), threadsPerThreadgroup: group)

        compute.setComputePipelineState(pipeline.integrateEmission)
        compute.setTexture(directions, index: 0)
        compute.setTexture(source, index: 1)
        compute.setTexture(bounce == 0 ? incident : emission, index: 2)
        compute.dispatchThreads(grid, threadsPerThreadgroup: tile)
      }
      emissionQuality = inputs.quality
    }
    compute.endEncoding()
    previous = inputs
    return true
  }

  private static let maxDirections = 32
}

extension RoomShader {
  static let transport = """

  float fromWindow(float2 point, float slope, texture2d<uint, access::read> surface) {
    float2 step = float2(slope, 1.) / max(1., abs(slope));
    for (float2 sample = point - step; sample.x >= 0. && sample.x < surface.get_width() && sample.y >= 0.; sample -= step) {
      uint material = surface.read(uint2(sample)).r;
      if (material == 2) return exp2(-distance(point, sample) / 85.);
      if (material != 0) break;
    }
    return 0.;
  }

  float fromLamp(float2 point, constant Light& light, texture2d<uint, access::read> surface) {
    float energy = lampField(point, light);
    if (energy <= 0.) return 0.;
    float2 delta = light.lamp.xy - point;
    float steps = max(abs(delta.x), abs(delta.y));
    float2 step = delta / max(1., steps);
    for (float index = 1.; index < steps; index += 1.) {
      float2 tap = point + index * step;
      if (any(tap < 0.) || any(tap >= float2(surface.get_width(), surface.get_height()))) break;
      uint material = surface.read(uint2(tap)).r;
      if (material != 0 && material != 3) return 0.;
    }
    return energy;
  }

  half furnitureTangent(uint2 pixel, texture2d<uint, access::read> surface) {
    uint2 last = uint2(surface.get_width(), surface.get_height()) - 1;
    uint2 left = uint2(max(pixel.x, 1u) - 1, pixel.y);
    uint2 top = uint2(pixel.x, max(pixel.y, 1u) - 1);
    int across = int(surface.read(left).r >= 4) + int(surface.read(min(pixel + uint2(1, 0), last)).r >= 4);
    int down = int(surface.read(top).r >= 4) + int(surface.read(min(pixel + uint2(0, 1), last)).r >= 4);
    return half(across - down);
  }

  struct TransportPass {
    uint count, window, lamp, padding;
  };

  kernel void illuminate(constant TransportPass& pass [[buffer(0)]],
                         constant Light& light [[buffer(1)]],
                         texture2d<uint, access::read> surface [[texture(0)]],
                         texture2d<float, access::read> visibility [[texture(1)]],
                         texture2d<half, access::write> incident [[texture(2)]],
                         texture2d<float, access::read> art [[texture(3)]],
                         texture2d<half, access::write> albedo [[texture(4)]],
                         uint2 pixel [[thread_position_in_grid]]) {
    uint layer = surface.read(pixel).r;
    float2 point = float2(pixel) + .5;
    float2 energy = 0.;
    if (layer != 2) {
      if (pass.window) energy.x = fromWindow(point, light.sky.y, surface);
      if (pass.lamp && light.lamp.z > 0. && layer != 3) energy.y = fromLamp(point, light, surface);
      if (layer != 3) energy *= 1. - contactAt(point, light, surface, visibility);
    }
    half tangent = layer >= 4 && any(energy > 0.) ? furnitureTangent(pixel, surface) : 0.h;
    incident.write(half4(half2(energy), half(layer), tangent), pixel);
    albedo.write(half4(half3(toLinear(art.read(pixel).rgb)), 1.h), pixel);
  }

  struct SweepLine {
    bool vertical, reverse;
    int length, width, base;
    float slope;
    float2 direction;

    bool pixelAt(int index, thread uint2& pixel) const {
      int major = reverse ? length - 1 - index : index;
      int minor = base + int(floor(slope * major + .5));
      pixel = vertical ? uint2(minor, major) : uint2(major, minor);
      return minor >= 0 && minor < width;
    }
  };

  SweepLine sweepLine(uint2 line, uint count, texture2d<half, access::read> albedoMap) {
    uint quadrant = count / 4;
    uint axis = line.y / quadrant;
    bool vertical = axis % 2 != 0;
    int length = vertical ? albedoMap.get_height() : albedoMap.get_width();
    int width = vertical ? albedoMap.get_width() : albedoMap.get_height();
    float slope = tan((float(line.y % quadrant) / float(quadrant) - .5) * M_PI_2_F);
    if (vertical) slope = -slope;
    float2 direction = (vertical ? float2(slope, 1.) : float2(1., slope)) * (axis < 2 ? 1. : -1.);
    int base = int(line.x) - max(0, int(floor(slope * (length - 1) + .5)));
    return { vertical, axis >= 2, length, width, base, slope, direction };
  }

  kernel void sweep(constant TransportPass& pass [[buffer(0)]],
                    constant Light& light [[buffer(1)]],
                    texture2d<half, access::read> albedoMap [[texture(0)]],
                    texture2d<half, access::read> incident [[texture(1)]],
                    texture2d_array<half, access::write> directions [[texture(2)]],
                    uint2 line [[thread_position_in_grid]]) {
    SweepLine ray = sweepLine(line, pass.count, albedoMap);
    half scatter = half(1. - exp2(-length(ray.direction) / 10.));
    half3 sky = 0.h, lamp = 0.h;
    half previous = 0.h;
    uint2 last = 0;
    for (int index = 0; index < ray.length; ++index) {
      uint2 pixel;
      if (!ray.pixelAt(index, pixel)) continue;
      half4 source = incident.read(pixel);
      bool interior = source.z != 0.h && source.z == previous;
      if (all(pixel != last) && incident.read(uint2(pixel.x, last.y)).z != 0.h &&
          incident.read(uint2(last.x, pixel.y)).z != 0.h) sky = lamp = 0.h;
      if (pass.window) directions.write(half4(interior ? half3(0.h) : sky, 1.h), pixel, 2 * line.y);
      if (pass.lamp) directions.write(half4(interior ? half3(0.h) : lamp, 1.h), pixel, 2 * line.y + 1);
      half3 albedo = albedoMap.read(pixel).rgb;
      if (source.z == 0.h) {
        if (pass.window) sky = mix(sky, albedo * source.x, scatter);
        if (pass.lamp) lamp = mix(lamp, albedo * source.y, scatter);
      } else {
        float2 outgoing = float2(source.w > 0.h ? 0. : ray.direction.x, source.w < 0.h ? 0. : ray.direction.y);
        if (pass.window) sky = dot(outgoing, float2(light.sky.y, 1.)) > 0. ? 0.h : albedo * source.x;
        if (pass.lamp) lamp = dot(outgoing, float2(pixel) + .5 - light.lamp.xy) > 0. ? 0.h : albedo * source.y;
      }
      previous = source.z;
      last = pixel;
    }
  }

  struct Irradiance {
    half3 sky, lamp;
  };

  Irradiance gatherDiffuse(texture2d_array<half, access::read> directions, uint2 pixel, constant TransportPass& pass) {
    float3 sky = 0., lamp = 0.;
    for (uint angle = 0; angle < pass.count; ++angle) {
      if (pass.window) sky += float3(directions.read(pixel, 2 * angle).rgb);
      if (pass.lamp) lamp += float3(directions.read(pixel, 2 * angle + 1).rgb);
    }
    return { half3(sky / float(pass.count)), half3(lamp / float(pass.count)) };
  }

  kernel void integrate(constant TransportPass& pass [[buffer(0)]],
                        texture2d_array<half, access::read> directions [[texture(0)]],
                        texture2d<half, access::write> window [[texture(1)]],
                        texture2d<half, access::write> candle [[texture(2)]],
                        uint2 pixel [[thread_position_in_grid]]) {
    Irradiance first = gatherDiffuse(directions, pixel, pass);
    if (pass.window) window.write(half4(first.sky, 1.h), pixel);
    if (pass.lamp) candle.write(half4(first.lamp, 1.h), pixel);
  }

  kernel void sweepDiffuse(constant TransportPass& pass [[buffer(0)]],
                           texture2d<half, access::read> albedoMap [[texture(0)]],
                           texture2d<uint, access::read> surface [[texture(1)]],
                           texture2d<half, access::read> firstWindow [[texture(2)]],
                           texture2d<half, access::read> firstCandle [[texture(3)]],
                           texture2d_array<half, access::write> directions [[texture(4)]],
                           uint2 line [[thread_position_in_grid]]) {
    SweepLine ray = sweepLine(line, pass.count, albedoMap);
    half scatter = half(1. - exp2(-length(ray.direction) / 7.));
    half3 sky = 0.h, lamp = 0.h, reflector = 0.h;
    uint2 last = 0;
    for (int index = 0; index < ray.length; ++index) {
      uint2 pixel;
      if (!ray.pixelAt(index, pixel)) continue;
      uint layer = surface.read(pixel).r;
      half3 firstSky = pass.window ? firstWindow.read(pixel).rgb : half3(0.h);
      half3 firstLamp = pass.lamp ? firstCandle.read(pixel).rgb : half3(0.h);
      if (all(pixel != last) && surface.read(uint2(pixel.x, last.y)).r != 0 &&
          surface.read(uint2(last.x, pixel.y)).r != 0) {
        sky = lamp = reflector = 0.h;
      }
      if (layer == 0 && any(reflector > 0.h)) {
        if (pass.window) sky = reflector * min(firstSky, 2.h * firstWindow.read(last).rgb);
        if (pass.lamp) lamp = reflector * min(firstLamp, 2.h * firstCandle.read(last).rgb);
      }
      if (pass.window) directions.write(half4(sky, 1.h), pixel, 2 * line.y);
      if (pass.lamp) directions.write(half4(lamp, 1.h), pixel, 2 * line.y + 1);
      half3 albedo = albedoMap.read(pixel).rgb;
      if (layer == 0) {
        if (pass.window) sky = mix(sky, albedo * firstSky, scatter);
        if (pass.lamp) lamp = mix(lamp, albedo * firstLamp, scatter);
      } else {
        sky = lamp = 0.h;
      }
      reflector = layer == 0 || layer == 2 ? half3(0.h) : albedo;
      last = pixel;
    }
  }

  kernel void accumulateDiffuse(constant TransportPass& pass [[buffer(0)]],
                                texture2d_array<half, access::read> directions [[texture(0)]],
                                texture2d<half, access::write> window [[texture(1)]],
                                texture2d<half, access::write> candle [[texture(2)]],
                                texture2d<half, access::read> firstWindow [[texture(3)]],
                                texture2d<half, access::read> firstCandle [[texture(4)]],
                                uint2 pixel [[thread_position_in_grid]]) {
    Irradiance second = gatherDiffuse(directions, pixel, pass);
    constexpr half gain = .45h;
    if (pass.window) window.write(half4(firstWindow.read(pixel).rgb + gain * second.sky, 1.h), pixel);
    if (pass.lamp) candle.write(half4(firstCandle.read(pixel).rgb + gain * second.lamp, 1.h), pixel);
  }

  uint emissionLayer(uint layer, uint kind) {
    return layer == 0 && (kind == Fur || kind == Hat) ? 1 : layer;
  }

  bool opaque(uint layer) {
    return layer != 0 && layer != 2;
  }

  bool blocksEmission(uint2 pixel, texture2d<uint, access::read> surface, texture2d<half, access::read> source) {
    return opaque(emissionLayer(surface.read(pixel).r, opticalMaterial(float4(source.read(pixel)))));
  }

  struct EmissionPass {
    uint count, bounce;
  };

  kernel void sweepEmission(constant EmissionPass& pass [[buffer(0)]],
                            texture2d<half, access::read> source [[texture(0)]],
                            texture2d<uint, access::read> surface [[texture(1)]],
                            texture2d<half, access::read> albedoMap [[texture(2)]],
                            texture2d_array<half, access::write> directions [[texture(3)]],
                            uint2 line [[thread_position_in_grid]]) {
    SweepLine ray = sweepLine(line, pass.count, albedoMap);
    bool bounce = pass.bounce != 0;
    half transmission = half(exp2(-length(ray.direction) / (bounce ? 7. : 14.)));
    half3 incoming = 0.h, rim = 0.h, reflector = 0.h;
    uint previous = 0;
    uint2 last = 0;
    for (int index = 0; index < ray.length; ++index) {
      uint2 pixel;
      if (!ray.pixelAt(index, pixel)) continue;
      half4 sample = source.read(pixel);
      uint kind = opticalMaterial(float4(sample));
      uint layer = emissionLayer(surface.read(pixel).r, kind);
      bool solid = opaque(layer);
      if (all(last != pixel) && !(solid && layer == previous) &&
          blocksEmission(uint2(last.x, pixel.y), surface, source) &&
          blocksEmission(uint2(pixel.x, last.y), surface, source)) incoming = reflector = 0.h;
      if (bounce && layer == 0 && any(reflector > 0.h)) {
        incoming = reflector * min(sample.rgb, 2.h * source.read(last).rgb);
      }
      half3 received = incoming + (solid && layer == previous ? rim : half3(0.h));
      directions.write(half4(received, 1.h), pixel, line.y);
      rim = solid ? .62h * received : half3(0.h);
      if (solid) incoming = 0.h;
      if (bounce) {
        half3 albedo = albedoMap.read(pixel).rgb;
        reflector = solid ? albedo : half3(0.h);
        if (layer == 0) incoming = mix(incoming, sample.rgb * albedo, 1.h - transmission);
      } else {
        half peak = max(sample.r, max(sample.g, sample.b));
        if (peak > 0.h && kind != PrimaryLamp && layer != 3) {
          half3 tint = half3(toLinear(float3(sample.rgb) / float(peak)));
          incoming = mix(incoming, tint, peak);
          rim *= 1.h - peak;
        }
        incoming *= transmission;
      }
      previous = layer;
      last = pixel;
    }
  }

  kernel void integrateEmission(constant EmissionPass& pass [[buffer(0)]],
                                texture2d_array<half, access::read> directions [[texture(0)]],
                                texture2d<half, access::read> source [[texture(1)]],
                                texture2d<half, access::write> result [[texture(2)]],
                                uint2 pixel [[thread_position_in_grid]]) {
    float3 sum = 0.;
    for (uint angle = 0; angle < pass.count; ++angle) sum += float3(directions.read(pixel, angle).rgb);
    half4 sample = source.read(pixel);
    half3 energy = half3(sum / float(pass.count));
    if (pass.bounce != 0) energy += sample.rgb;
    result.write(half4(energy, sample.a), pixel);
  }
  """
}
