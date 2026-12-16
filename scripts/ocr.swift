// Read the text burned into a video: one frame a second through Apple's Vision
// framework, keeping each distinct caption once. macOS only.
// Build: swiftc -O scripts/ocr.swift -o .cache/ocr    Use: .cache/ocr video.mp4
import AVFoundation
import Foundation
import Vision

let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let duration = CMTimeGetSeconds(asset.duration)
let gen = AVAssetImageGenerator(asset: asset)
gen.appliesPreferredTrackTransform = true
gen.requestedTimeToleranceBefore = .zero
gen.requestedTimeToleranceAfter = .zero
gen.maximumSize = CGSize(width: 1080, height: 1920)

var seen = Set<String>()
var lines = [String]()
var t = 0.25
while t < max(duration, 0.3) {
  if let img = try? gen.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil) {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    try? VNImageRequestHandler(cgImage: img).perform([req])
    let frame = (req.results ?? [])
      .compactMap { $0.topCandidates(1).first }
      .filter { $0.confidence > 0.5 }
      .map { $0.string.trimmingCharacters(in: .whitespaces) }
      .filter { $0.count > 1 }
      .joined(separator: " ")
    let key = frame.lowercased().filter { $0.isLetter || $0.isNumber }
    if !key.isEmpty && !seen.contains(key) {
      seen.insert(key)
      lines.append(frame)
    }
  }
  t += 1.0
}
print(lines.joined(separator: "\n"))
