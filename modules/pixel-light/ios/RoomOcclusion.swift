import Metal

final class RoomOcclusion {
  private var previousRelief = Data()
  private var previousOptics = Data()
  private var previousMask = Data()
  private var quality: UInt32?
  private(set) var geometry: MTLTexture?
  let field: MTLTexture

  init?(device: MTLDevice) {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r8Unorm, width: 180, height: 100, mipmapped: false)
    descriptor.usage = [.shaderRead, .shaderWrite]
    descriptor.storageMode = .private
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    field = texture
  }

  private func includeChanges(_ previous: Data, _ next: Data, channels: Int,
                              lower: inout SIMD2<Int>, upper: inout SIMD2<Int>) {
    if previous == next { return }
    let pitch = field.width * channels
    previous.withUnsafeBytes { before in
      next.withUnsafeBytes { after in
        for row in 0..<field.height {
          let offset = row * pitch
          if memcmp(before.baseAddress! + offset, after.baseAddress! + offset, pitch) == 0 { continue }
          for column in 0..<field.width {
            let index = offset + (column + 1) * channels - 1
            if before[index] == after[index] { continue }
            lower.x = min(lower.x, column)
            lower.y = min(lower.y, row)
            upper.x = max(upper.x, column + 1)
            upper.y = max(upper.y, row + 1)
          }
        }
      }
    }
  }

  func update(_ relief: Data, tier: UInt32, pipeline: RoomPipelines, command: MTLCommandBuffer,
              optics: MTLTexture, opticsBytes: Data, surface: MTLTexture, mask: Data) -> Bool {
    let radius = 2 + 2 * Int(tier)
    let size = SIMD2(field.width, field.height)
    var lower = SIMD2<Int>.zero, upper = size
    if quality == tier {
      lower = size
      upper = .zero
      includeChanges(previousRelief, relief, channels: 1, lower: &lower, upper: &upper)
      includeChanges(previousOptics, opticsBytes, channels: 4, lower: &lower, upper: &upper)
      includeChanges(previousMask, mask, channels: 1, lower: &lower, upper: &upper)
      if upper == .zero { previousOptics = opticsBytes; return true }
      lower = SIMD2(max(0, lower.x - radius), max(0, lower.y - radius))
      upper = SIMD2(min(size.x, upper.x + radius), min(size.y, upper.y + radius))
    }
    let reuse = previousRelief == relief && geometry != nil
    guard let geometry = reuse ? self.geometry : pipeline.texture(.r8Uint, bytes: relief),
          let compute = command.makeComputeCommandEncoder() else { return false }
    var options = SIMD4(UInt32(lower.x), UInt32(lower.y), UInt32(radius), 0)
    compute.setComputePipelineState(pipeline.ambient)
    compute.setBytes(&options, length: MemoryLayout.size(ofValue: options), index: 0)
    compute.setTexture(geometry, index: 0)
    compute.setTexture(field, index: 1)
    compute.setTexture(optics, index: 2)
    compute.setTexture(surface, index: 3)
    compute.dispatchThreads(MTLSize(width: upper.x - lower.x, height: upper.y - lower.y, depth: 1),
                            threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
    compute.endEncoding()
    self.geometry = geometry
    previousRelief = relief
    previousMask = mask
    previousOptics = opticsBytes
    quality = tier
    return true
  }
}

extension RoomShader {
  static let ambient = """

  constant float2 azimuths[] = {
    {1,0}, {0,1}, {-1,0}, {0,-1}, {1,1}, {-1,1}, {1,-1}, {-1,-1},
    {1,.5}, {.5,1}, {-1,.5}, {-.5,1}, {1,-.5}, {.5,-1}, {-1,-.5}, {-.5,-1}
  };

  float contactWeight(uint first, uint second) {
    if (first == second || first == 3 || second == 3) return 1.;
    float front = first == 0 ? 0. : casterDepth(first);
    float back = second == 0 ? 0. : casterDepth(second);
    float separation = abs(front - back);
    return 1. - smoothstep(2., 12., separation);
  }

  kernel void ambientOcclusion(constant uint4& options [[buffer(0)]],
                               texture2d<uint, access::read> relief [[texture(0)]],
                               texture2d<float, access::write> result [[texture(1)]],
                               texture2d<float, access::read> optics [[texture(2)]],
                               texture2d<uint, access::read> surface [[texture(3)]],
                               uint2 offset [[thread_position_in_grid]]) {
    uint2 pixel = offset + options.xy;
    uint center = relief.read(pixel).r;
    uint plane = center & 112;
    uint radius = options.z;
    uint count = radius == 6 ? 16 : radius == 4 ? 8 : 4;
    uint tag = opticalTag(optics.read(pixel));
    uint support = surface.read(pixel).r;
    uint material = tag & 7u;
    bool object = shadeableObject(material);
    bool ground = !(center & 128);
    uint contactRadius = radius == 2 ? 1 : 2;
    float blocked = 0.;
    if (ground || object) {
      for (uint ray = 0; ray < count; ++ray) {
        float horizon = 0.;
        bool touching = object;
        for (uint step = 1; step <= (ground ? radius : contactRadius); ++step) {
          float2 delta = round(azimuths[ray] * float(step));
          uint2 sample = uint2(int2(pixel) + int2(delta));
          if (sample.x >= relief.get_width() || sample.y >= relief.get_height()) break;
          uint neighbor = relief.read(sample).r;
          if (touching && step <= contactRadius) {
            uint adjacent = opticalTag(optics.read(sample));
            uint other = adjacent & 7u;
            uint adjacentSupport = surface.read(sample).r;
            if (adjacent != tag || adjacentSupport != support || (material == Hard && (neighbor & 15) > (center & 15) + 3)) {
              if (shadeableObject(other)) {
                float density = other == Hard || other == PrimaryLamp ? .62 : .44;
                horizon = max(horizon, density * contactWeight(support, adjacentSupport) / dot(delta, delta));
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
            float2 scale = horizontal ? float2(1., .85) : float2(1.);
            float2 run = delta * scale;
            float distance2 = dot(run, run);
            float height2 = rise * (.55 * rise + .55);
            float grounding = horizontal && (neighbor & 128) ? smoothstep(1., 8., rise) : 0.;
            float falloff = 1. / (1. + mix(.15, .085, grounding) * distance2);
            horizon = max(horizon, falloff * height2 / (height2 + distance2));
          }
          if (corner) break;
        }
        float skyWeight = 1. + dot(normalize(azimuths[ray]), float2(-.35, -.45));
        blocked += skyWeight * horizon;
      }
    }
    result.write(float4(min(.85, 1.18 * blocked / float(count))), pixel);
  }
  """
}
