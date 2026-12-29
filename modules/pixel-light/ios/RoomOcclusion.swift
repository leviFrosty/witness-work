import Metal

final class RoomOcclusion {
  private var previousRelief = Data()
  private var previousOptics = Data()
  private var previousMask = Data()
  private var quality: UInt32?
  let field: MTLTexture

  init?(device: MTLDevice) {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r8Unorm, width: 180, height: 100, mipmapped: false)
    descriptor.usage = [.shaderRead, .shaderWrite]
    descriptor.storageMode = .private
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    field = texture
  }

  private func changedRows(_ previous: Data, _ next: Data, channels: Int) -> Range<Int>? {
    if previous == next { return nil }
    let pitch = field.width * channels, height = field.height
    return previous.withUnsafeBytes { before in
      next.withUnsafeBytes { after in
        func equal(_ row: Int) -> Bool {
          let offset = row * pitch
          if memcmp(before.baseAddress! + offset, after.baseAddress! + offset, pitch) == 0 { return true }
          if channels == 1 { return false }
          for alpha in stride(from: offset + 3, to: offset + pitch, by: 4) {
            if before[alpha] != after[alpha] { return false }
          }
          return true
        }
        var start = 0, end = height
        while start < end && equal(start) { start += 1 }
        if start == height { return nil }
        while end > start && equal(end - 1) { end -= 1 }
        return start..<end
      }
    }
  }

  func update(_ relief: Data, tier: UInt32, pipeline: RoomPipelines, command: MTLCommandBuffer,
              optics: MTLTexture, opticsBytes: Data, surface: MTLTexture, mask: Data) -> Bool {
    let radius = 2 + 2 * Int(tier)
    var rows = 0..<field.height
    if quality == tier {
      if previousRelief == relief && previousOptics == opticsBytes && previousMask == mask { return true }
      let changes = [changedRows(previousRelief, relief, channels: 1),
                     changedRows(previousOptics, opticsBytes, channels: 4),
                     changedRows(previousMask, mask, channels: 1)].compactMap { $0 }
      guard let start = changes.map(\.lowerBound).min(), let end = changes.map(\.upperBound).max()
      else { previousOptics = opticsBytes; return true }
      rows = max(0, start - radius)..<min(field.height, end + radius)
    }
    guard let geometry = pipeline.texture(.r8Uint, bytes: relief),
          let compute = command.makeComputeCommandEncoder() else { return false }
    var options = SIMD2(UInt32(rows.lowerBound), UInt32(radius))
    compute.setComputePipelineState(pipeline.ambient)
    compute.setBytes(&options, length: MemoryLayout.size(ofValue: options), index: 0)
    compute.setTexture(geometry, index: 0)
    compute.setTexture(field, index: 1)
    compute.setTexture(optics, index: 2)
    compute.setTexture(surface, index: 3)
    compute.dispatchThreads(MTLSize(width: field.width, height: rows.count, depth: 1),
                            threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
    compute.endEncoding()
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

  kernel void ambientOcclusion(constant uint2& options [[buffer(0)]],
                               texture2d<uint, access::read> relief [[texture(0)]],
                               texture2d<float, access::write> result [[texture(1)]],
                               texture2d<float, access::read> optics [[texture(2)]],
                               texture2d<uint, access::read> surface [[texture(3)]],
                               uint2 offset [[thread_position_in_grid]]) {
    uint2 pixel = offset + uint2(0, options.x);
    uint center = relief.read(pixel).r;
    uint plane = center & 112;
    uint radius = options.y;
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
                float density = other == Hard || other == PrimaryLamp ? .46 : .32;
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
            float2 scale = plane == 16 ? float2(1., 1.25) : float2(1.);
            float2 run = delta * scale;
            float distance2 = dot(run, run);
            float height2 = rise * (.45 * rise + .45);
            float falloff = 1. / (1. + .14 * distance2);
            horizon = max(horizon, falloff * height2 / (height2 + distance2));
          }
          if (corner) break;
        }
        blocked += horizon;
      }
    }
    result.write(float4(blocked / float(count)), pixel);
  }
  """
}
