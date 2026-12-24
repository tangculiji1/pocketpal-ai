import Foundation
import React
import UIKit
import SSZipArchive
#if canImport(StableDiffusion)
import StableDiffusion
import CoreML
#endif

@objc(LocalImageGenModule)
class LocalImageGenModule: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  private var modelDir: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("sd-model", isDirectory: true)
  }
  private var resourcesDir: URL { modelDir.appendingPathComponent("Resources", isDirectory: true) }

  @objc func modelStatus(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let fm = FileManager.default
    let ready = fm.fileExists(atPath: resourcesDir.appendingPathComponent("Unet.mlmodelc").path)
    var size: Int64 = 0
    if let e = fm.enumerator(at: modelDir, includingPropertiesForKeys: [.fileSizeKey]) {
      for case let url as URL in e {
        size += Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
      }
    }
    resolve(["ready": ready, "sizeBytes": size, "path": resourcesDir.path])
  }

  @objc func downloadModel(_ urlString: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let url = URL(string: urlString) else { reject("bad_url", "Invalid model URL", nil); return }
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let fm = FileManager.default
        try fm.createDirectory(at: self.modelDir, withIntermediateDirectories: true)
        let zipURL = self.modelDir.appendingPathComponent("model.zip")
        let data = try Data(contentsOf: url)
        try data.write(to: zipURL)
        if fm.fileExists(atPath: self.resourcesDir.path) { try fm.removeItem(at: self.resourcesDir) }
        let ok = SSZipArchive.unzipFile(atPath: zipURL.path, toDestination: self.modelDir.path)
        try? fm.removeItem(at: zipURL)
        guard ok else { throw NSError(domain: "LocalImageGen", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unzip failed"]) }
        // Some zips nest Resources/Resources
        let nested = self.resourcesDir.appendingPathComponent("Resources", isDirectory: true)
        if fm.fileExists(atPath: nested.appendingPathComponent("Unet.mlmodelc").path) {
          for item in try fm.contentsOfDirectory(atPath: nested.path) {
            try fm.moveItem(at: nested.appendingPathComponent(item), to: self.resourcesDir.appendingPathComponent(item))
          }
          try? fm.removeItem(at: nested)
        }
        resolve(["ready": fm.fileExists(atPath: self.resourcesDir.appendingPathComponent("Unet.mlmodelc").path)])
      } catch { reject("download_failed", error.localizedDescription, error) }
    }
  }

  @objc func deleteModel(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    try? FileManager.default.removeItem(at: modelDir)
    resolve(true)
  }

  @objc func generate(_ prompt: String, negativePrompt: String, referencePath: String?, strength: Double, steps: Int, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      #if canImport(StableDiffusion)
      guard #available(iOS 17.0, *) else { reject("ios_version", "Local image generation needs iOS 17+", nil); return }
      do {
        let config = MLModelConfiguration()
        config.computeUnits = .cpuAndNeuralEngine
        let pipeline = try StableDiffusionPipeline(resourcesAt: self.resourcesDir, controlNet: [], configuration: config, disableSafety: true, reduceMemory: true)
        try pipeline.loadResources()
        var cfg = StableDiffusionPipeline.Configuration(prompt: prompt)
        cfg.negativePrompt = negativePrompt
        cfg.stepCount = max(1, min(50, steps))
        cfg.guidanceScale = 7.5
        cfg.seed = UInt32.random(in: 0..<UInt32.max)
        cfg.imageCount = 1
        cfg.disableSafety = true
        cfg.schedulerType = .dpmSolverMultistepScheduler
        if let referencePath, !referencePath.isEmpty {
          let path = referencePath.replacingOccurrences(of: "file://", with: "")
          if let img = UIImage(contentsOfFile: path), let cg = Self.square512(img) {
            cfg.startingImage = cg
            cfg.strength = Float(max(0.05, min(0.95, strength)))
          }
        }
        let images = try pipeline.generateImages(configuration: cfg) { _ in true }
        pipeline.unloadResources()
        guard let cg = images.first ?? nil, let data = UIImage(cgImage: cg).pngData() else {
          reject("no_image", "Generation returned no image", nil); return
        }
        let outDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("generated-images", isDirectory: true)
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        let out = outDir.appendingPathComponent("sd-\(Int(Date().timeIntervalSince1970)).png")
        try data.write(to: out)
        resolve(["uri": out.absoluteString, "path": out.path, "width": 512, "height": 512, "size": data.count])
      } catch { reject("generate_failed", error.localizedDescription, error) }
      #else
      reject("unavailable", "StableDiffusion package not linked", nil)
      #endif
    }
  }

  private static func square512(_ image: UIImage) -> CGImage? {
    let size = CGSize(width: 512, height: 512)
    let renderer = UIGraphicsImageRenderer(size: size)
    let scaled = renderer.image { _ in
      let scale = max(size.width / image.size.width, size.height / image.size.height)
      let w = image.size.width * scale, h = image.size.height * scale
      image.draw(in: CGRect(x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h))
    }
    return scaled.cgImage
  }
}
