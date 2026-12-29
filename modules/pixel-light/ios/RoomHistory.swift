import Metal

final class RoomHistory {
  private var image: MTLTexture?
  private var previous: RoomUniforms?

  func invalidate() {
    previous = nil
  }

  func bind(_ light: inout RoomUniforms, target: MTLTexture, fallback: MTLTexture,
            encoder: MTLRenderCommandEncoder) {
    light.historyWeight = 0
    guard light.flags.x > 0, light.flags.w == 0, light.lamp.w > 0 else {
      invalidate()
      encoder.setFragmentTexture(fallback, index: 8)
      return
    }
    if image?.width != target.width || image?.height != target.height {
      let descriptor = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: target.pixelFormat, width: target.width, height: target.height, mipmapped: false)
      descriptor.storageMode = .private
      descriptor.usage = .shaderRead
      image = target.device.makeTexture(descriptor: descriptor)
      invalidate()
    }
    if let previous, let image, light.flags == previous.flags,
       light.lamp.w > previous.lamp.w, light.lamp.w - previous.lamp.w <= 0.11,
       light.lamp.x == previous.lamp.x, light.lamp.y == previous.lamp.y,
       (light.lamp.z > 0) == (previous.lamp.z > 0), light.tuning == previous.tuning,
       light.sky.y == previous.sky.y, light.sky.w == previous.sky.w,
       light.rearWall == previous.rearWall, light.sourceRadius == previous.sourceRadius,
       light.beam == previous.beam, light.pulse == previous.pulse, light.lampTint == previous.lampTint {
      light.historyWeight = 0.68
      encoder.setFragmentTexture(image, index: 8)
    } else {
      encoder.setFragmentTexture(fallback, index: 8)
    }
    previous = light
  }

  func capture(_ target: MTLTexture, command: MTLCommandBuffer) -> Bool {
    guard previous != nil else { return true }
    guard let image, let blit = command.makeBlitCommandEncoder() else { return false }
    blit.copy(from: target, to: image)
    blit.endEncoding()
    return true
  }
}
