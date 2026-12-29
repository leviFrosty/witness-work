import Metal

final class RoomPipelines {
  static let shared = MTLCreateSystemDefaultDevice().flatMap { try? RoomPipelines(device: $0) }
  private static let readyLock = NSLock()
  private static var ready = false
  private static var cachedValue: RoomPipelines?

  static var isReady: Bool {
    readyLock.lock()
    defer { readyLock.unlock() }
    return ready
  }

  static var cached: RoomPipelines? {
    readyLock.lock()
    defer { readyLock.unlock() }
    return ready ? cachedValue : nil
  }

  static func load() -> RoomPipelines? {
    let value = shared
    readyLock.lock()
    cachedValue = value
    ready = true
    readyLock.unlock()
    return value
  }

  let device: MTLDevice
  let color: MTLRenderPipelineState
  let present: MTLRenderPipelineState
  let shadows: MTLComputePipelineState?
  let projectedShadows: MTLComputePipelineState
  let illuminate: MTLComputePipelineState
  let sweep: MTLComputePipelineState
  let integrate: MTLComputePipelineState
  let sweepDiffuse: MTLComputePipelineState
  let accumulateDiffuse: MTLComputePipelineState
  let sweepEmission: MTLComputePipelineState
  let integrateEmission: MTLComputePipelineState
  let ambient: MTLComputePipelineState

  private init(device: MTLDevice) throws {
    self.device = device
    let library = try device.makeLibrary(source: RoomShader.raster + RoomShader.transport + RoomShader.ambient, options: nil)
    func kernel(_ name: String) throws -> MTLComputePipelineState {
      guard let function = library.makeFunction(name: name) else { throw MTLLibraryError(.functionNotFound) }
      return try device.makeComputePipelineState(function: function)
    }
    projectedShadows = try kernel("projectedOcclusion")
    illuminate = try kernel("illuminate")
    sweep = try kernel("sweep")
    integrate = try kernel("integrate")
    sweepDiffuse = try kernel("sweepDiffuse")
    accumulateDiffuse = try kernel("accumulateDiffuse")
    sweepEmission = try kernel("sweepEmission")
    integrateEmission = try kernel("integrateEmission")
    ambient = try kernel("ambientOcclusion")
    let descriptor = MTLRenderPipelineDescriptor()
    descriptor.vertexFunction = library.makeFunction(name: "cover")
    descriptor.fragmentFunction = library.makeFunction(name: "lightRoom")
    descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
    color = try device.makeRenderPipelineState(descriptor: descriptor)
    descriptor.fragmentFunction = library.makeFunction(name: "presentRoom")
    present = try device.makeRenderPipelineState(descriptor: descriptor)
    #if targetEnvironment(simulator)
    shadows = nil
    #else
    if #available(iOS 17, *), device.supportsFamily(.apple9), device.supportsRaytracing,
       let rays = try? device.makeLibrary(source: RoomShader.contact, options: nil),
       let function = rays.makeFunction(name: "occlusion") {
      shadows = try? device.makeComputePipelineState(function: function)
    } else {
      shadows = nil
    }
    #endif
  }

  func texture(_ format: MTLPixelFormat, bytes: Data) -> MTLTexture? {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: 180, height: 100, mipmapped: false)
    descriptor.storageMode = .shared
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    bytes.withUnsafeBytes { raw in
      texture.replace(region: MTLRegionMake2D(0, 0, 180, 100), mipmapLevel: 0, withBytes: raw.baseAddress!, bytesPerRow: bytes.count / 100)
    }
    return texture
  }

  func surfaceTexture(mask: Data) -> MTLTexture? {
    let pixels = 180 * 100
    guard mask.count == pixels || mask.count == 2 * pixels else { return nil }
    var packed = Data(count: 2 * pixels)
    packed.withUnsafeMutableBytes { (destination: UnsafeMutableRawBufferPointer) in
      mask.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
        for pixel in 0..<pixels {
          destination[2 * pixel] = source[pixel]
          if source.count > pixels { destination[2 * pixel + 1] = source[pixels + pixel] }
        }
      }
    }
    return texture(.rg8Uint, bytes: packed)
  }

  private func casterDepth(_ material: UInt8) -> Float? {
    switch material {
    case 1: return Float(RoomUniforms.petBaseline)
    case 4...103: return Float(material) - 4
    case 129...143: return 128 - Float(material)
    case 144...243: return Float(material) - 144
    default: return nil
    }
  }

  func makeCaster(_ mask: Data, command: MTLCommandBuffer) -> MTLAccelerationStructure? {
    guard mask.count == 18000 || mask.count == 36000 else { return nil }
    var vertices = [SIMD3<Float>]()
    mask.withUnsafeBytes { raw in
      let pixels = raw.bindMemory(to: UInt8.self)
      for offset in Swift.stride(from: 0, to: pixels.count, by: 180) {
        let row = offset / 180 % 100
        var column = 0
        while column < 180 {
          let material = pixels[offset + column]
          guard let depth = casterDepth(material) else { column += 1; continue }
          let start = column
          while column < 180 && pixels[offset + column] == material { column += 1 }
          let left = Float(start), right = Float(column), top = Float(row)
          let upper = SIMD3(left, top, depth), lower = SIMD3(right, top + 1, depth)
          vertices += [upper, SIMD3(right, top, depth), lower, upper, lower, SIMD3(left, top + 1, depth)]
        }
      }
    }
    let stride = MemoryLayout<SIMD3<Float>>.stride
    guard !vertices.isEmpty, let buffer = device.makeBuffer(bytes: vertices, length: vertices.count * stride) else { return nil }
    let geometry = MTLAccelerationStructureTriangleGeometryDescriptor()
    geometry.vertexBuffer = buffer
    geometry.vertexStride = stride
    geometry.vertexFormat = .float3
    geometry.triangleCount = vertices.count / 3
    geometry.opaque = true
    let descriptor = MTLPrimitiveAccelerationStructureDescriptor()
    descriptor.geometryDescriptors = [geometry]
    let sizes = device.accelerationStructureSizes(descriptor: descriptor)
    guard let caster = device.makeAccelerationStructure(size: sizes.accelerationStructureSize),
          let scratch = device.makeBuffer(length: sizes.buildScratchBufferSize, options: .storageModePrivate),
          let build = command.makeAccelerationStructureCommandEncoder() else { return nil }
    build.build(accelerationStructure: caster, descriptor: descriptor, scratchBuffer: scratch, scratchBufferOffset: 0)
    build.endEncoding()
    return caster
  }
}

final class RoomShadows {
  private struct Inputs: Equatable {
    let lamp: SIMD2<Float>
    let height: Float
    let sourceRadius: Float
    let baseline: Float
    let lit: Bool
    let direction: Float
    let tier: UInt32
    let tracing: Bool
  }

  private var previous: Inputs?
  private var caster: MTLAccelerationStructure?
  private var rearWall: Float?
  let visibility: MTLTexture

  init?(device: MTLDevice) {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rg8Unorm, width: 180, height: 100, mipmapped: false)
    descriptor.usage = [.shaderRead, .shaderWrite]
    descriptor.storageMode = .private
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    visibility = texture
  }

  func invalidate() {
    previous = nil
    caster = nil
    rearWall = nil
  }

  func update(_ light: inout RoomUniforms, tracing: Bool, pipeline: RoomPipelines, command: MTLCommandBuffer,
              mask: Data, surface: MTLTexture) -> Bool {
    light.flags.z = 0
    guard light.flags.y & 1 != 0 else { return true }
    if rearWall == nil {
      let floor = RoomUniforms.floorTop
      let back = mask.withUnsafeBytes { raw in
        raw.bindMemory(to: UInt8.self).reduce(floor) { depth, layer in
          layer >= 4 && layer < 4 + floor ? min(depth, Int(layer) - 4) : depth
        }
      }
      rearWall = back < floor ? Float(max(0, back - 2)) : 0
    }
    light.rearWall = rearWall ?? 0
    let inputs = Inputs(lamp: SIMD2(light.lamp.x, light.lamp.y), height: light.tuning.y,
                        sourceRadius: light.sourceRadius, baseline: light.sky.w,
                        lit: light.lamp.z > 0, direction: light.sky.y, tier: light.flags.x,
                        tracing: tracing && light.flags.x == 2 && pipeline.shadows != nil)
    if previous == inputs {
      if inputs.tracing && caster != nil { light.flags.z = 1 }
      return true
    }
    if inputs.tracing && caster == nil { caster = pipeline.makeCaster(mask, command: command) }
    guard let compute = command.makeComputeCommandEncoder() else { return false }
    if inputs.tracing, let caster, let shadows = pipeline.shadows {
      light.flags.z = 1
      compute.setComputePipelineState(shadows)
      compute.setAccelerationStructure(caster, bufferIndex: 0)
    } else {
      compute.setComputePipelineState(pipeline.projectedShadows)
    }
    compute.setBytes(&light, length: MemoryLayout<RoomUniforms>.stride, index: 1)
    compute.setTexture(visibility, index: 0)
    compute.setTexture(surface, index: 1)
    compute.dispatchThreads(MTLSize(width: visibility.width, height: visibility.height, depth: 1),
                            threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
    compute.endEncoding()
    previous = inputs
    return true
  }
}
