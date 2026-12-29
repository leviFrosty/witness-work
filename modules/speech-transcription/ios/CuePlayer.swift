import AVFoundation
import AudioToolbox

/**
 * Plays the short start and end cues as system sounds. A recording session
 * silences app audio, and stopping an app player would deactivate the shared
 * session under the microphone; system sounds do neither (`AudioCapture` lets
 * them through while recording) and follow the silent switch.
 *
 * When scaled below full volume, the short linear PCM WAV is attenuated into a
 * cached temp file so `AudioServicesPlaySystemSound` still plays during
 * recording without touching the audio session.
 *
 * Main thread only.
 */
final class CuePlayer {
  private var sounds: [String: SystemSoundID] = [:]
  private var tempFiles: [URL] = []

  /// `uri` is a local file URL to a short linear PCM sound.
  func play(_ uri: String, volume: Double = 1.0) {
    let clamped = min(1.0, max(0.0, volume))
    guard clamped > 0, let url = URL(string: uri), url.isFileURL else { return }

    let bucket = clamped >= 0.99 ? 100 : max(5, Int((clamped * 20).rounded()) * 5)
    let key = "\(url.absoluteString)#\(bucket)"
    var id = sounds[key] ?? 0
    if id == 0 {
      let targetUrl: URL
      if bucket >= 100 {
        targetUrl = url
      } else if let scaled = writeScaledWav(from: url, gain: Float(bucket) / 100.0) {
        tempFiles.append(scaled)
        targetUrl = scaled
      } else {
        targetUrl = url
      }
      guard AudioServicesCreateSystemSoundID(targetUrl as CFURL, &id) == kAudioServicesNoError else {
        return
      }
      sounds[key] = id
    }
    AudioServicesPlaySystemSound(id)
  }

  private func writeScaledWav(from sourceUrl: URL, gain: Float) -> URL? {
    guard
      let input = try? AVAudioFile(forReading: sourceUrl),
      let buffer = AVAudioPCMBuffer(
        pcmFormat: input.processingFormat,
        frameCapacity: AVAudioFrameCount(input.length)
      ),
      (try? input.read(into: buffer)) != nil,
      let channels = buffer.floatChannelData
    else { return nil }

    let frames = Int(buffer.frameLength)
    let channelCount = Int(buffer.format.channelCount)
    for ch in 0..<channelCount {
      let samples = channels[ch]
      for i in 0..<frames {
        samples[i] *= gain
      }
    }

    let outUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("ww-cue-\(UUID().uuidString).wav")
    guard
      let output = try? AVAudioFile(
        forWriting: outUrl,
        settings: input.fileFormat.settings,
        commonFormat: input.processingFormat.commonFormat,
        interleaved: input.processingFormat.isInterleaved
      ),
      (try? output.write(from: buffer)) != nil
    else {
      try? FileManager.default.removeItem(at: outUrl)
      return nil
    }
    return outUrl
  }

  deinit {
    sounds.values.forEach { AudioServicesDisposeSystemSoundID($0) }
    tempFiles.forEach { try? FileManager.default.removeItem(at: $0) }
  }
}
