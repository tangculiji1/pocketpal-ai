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

  // Expected size of DreamShaper-8_palettized_split_einsum_v2_compiled.zip
  // (verified against Hugging Face X-Linked-Size / Content-Range).
  private static let expectedZipBytes: Int64 = 916_258_175

  @objc func downloadModel(_ urlString: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let url = URL(string: urlString) else { reject("bad_url", "Invalid model URL", nil); return }
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let fm = FileManager.default
        try fm.createDirectory(at: self.modelDir, withIntermediateDirectories: true)
        let zipURL = self.modelDir.appendingPathComponent("model.zip")
        // Primary URL first, then the hf-mirror host as a fallback.
        var candidates = [url]
        if var comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
           comps.host == "huggingface.co" {
          comps.host = "hf-mirror.com"
          if let mirror = comps.url { candidates.append(mirror) }
        }
        var lastError: Error?
        var downloaded = false
        for candidate in candidates where !downloaded {
          for attempt in 1...4 where !downloaded {
            do {
              try self.downloadZip(from: candidate, to: zipURL)
              try self.validateZip(at: zipURL)
              downloaded = true
            } catch {
              lastError = error
              if attempt < 4 { Thread.sleep(forTimeInterval: Double(attempt) * 2) }
            }
          }
          if !downloaded { try? fm.removeItem(at: self.resumeDataURL) }
        }
        guard downloaded else {
          throw NSError(domain: "LocalImageGen", code: 3, userInfo: [NSLocalizedDescriptionKey:
            "Model download failed: \(lastError?.localizedDescription ?? "unknown error"). Check Wi-Fi/VPN and tap Download again; partial progress is kept for resume."])
        }
        // Unzip into a staging dir first so a bad archive never wipes a
        // previously working model.
        let staging = self.modelDir.appendingPathComponent("staging", isDirectory: true)
        try? fm.removeItem(at: staging)
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        var unzipError: NSError?
        let ok = SSZipArchive.unzipFile(atPath: zipURL.path, toDestination: staging.path, overwrite: true, password: nil, error: &unzipError, delegate: nil)
        guard ok else {
          throw NSError(domain: "LocalImageGen", code: 2, userInfo: [NSLocalizedDescriptionKey:
            "Unzip failed: \(unzipError?.localizedDescription ?? "archive could not be extracted"). Delete the model and download again."])
        }
        // Zip root is Resources/…; tolerate a nested Resources/Resources.
        var extracted = staging.appendingPathComponent("Resources", isDirectory: true)
        let nested = extracted.appendingPathComponent("Resources", isDirectory: true)
        if fm.fileExists(atPath: nested.appendingPathComponent("Unet.mlmodelc").path) {
          extracted = nested
        }
        guard fm.fileExists(atPath: extracted.appendingPathComponent("Unet.mlmodelc").path) else {
          throw NSError(domain: "LocalImageGen", code: 4, userInfo: [NSLocalizedDescriptionKey:
            "Downloaded archive did not contain Resources/Unet.mlmodelc. Delete the model and download again."])
        }
        if fm.fileExists(atPath: self.resourcesDir.path) { try fm.removeItem(at: self.resourcesDir) }
        try fm.moveItem(at: extracted, to: self.resourcesDir)
        try? fm.removeItem(at: staging)
        try? fm.removeItem(at: zipURL)
        try? fm.removeItem(at: self.resumeDataURL)
        resolve(["ready": fm.fileExists(atPath: self.resourcesDir.appendingPathComponent("Unet.mlmodelc").path)])
      } catch { reject("download_failed", error.localizedDescription, error) }
    }
  }

  private var resumeDataURL: URL { modelDir.appendingPathComponent("model.resume") }

  /// Streams the ~916 MB archive to disk with URLSession (never loads it
  /// into memory), resuming from saved resume data when available.
  private func downloadZip(from url: URL, to zipURL: URL) throws {
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 3600
    config.waitsForConnectivity = true
    let session = URLSession(configuration: config)
    defer { session.finishTasksAndInvalidate() }
    let semaphore = DispatchSemaphore(value: 0)
    var resultError: Error?
    let completion: (URL?, URLResponse?, Error?) -> Void = { [weak self] tempURL, response, error in
      defer { semaphore.signal() }
      guard let self else { return }
      if let error {
        // Keep resume data so the next attempt / app launch continues
        // instead of restarting the 916 MB download from zero.
        if let resume = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
          try? resume.write(to: self.resumeDataURL)
        }
        resultError = error
        return
      }
      if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
        resultError = NSError(domain: "LocalImageGen", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "Server returned HTTP \(http.statusCode)"])
        return
      }
      guard let tempURL else {
        resultError = NSError(domain: "LocalImageGen", code: 5, userInfo: [NSLocalizedDescriptionKey: "Download finished without a file"])
        return
      }
      do {
        let fm = FileManager.default
        try? fm.removeItem(at: zipURL)
        try fm.moveItem(at: tempURL, to: zipURL)
        try? fm.removeItem(at: self.resumeDataURL)
      } catch { resultError = error }
    }
    let task: URLSessionDownloadTask
    if let resume = try? Data(contentsOf: resumeDataURL), !resume.isEmpty {
      task = session.downloadTask(withResumeData: resume, completionHandler: completion)
    } else {
      var request = URLRequest(url: url)
      request.setValue("SeeAi/1.0 (iOS)", forHTTPHeaderField: "User-Agent")
      task = session.downloadTask(with: request, completionHandler: completion)
    }
    task.resume()
    semaphore.wait()
    if let resultError { throw resultError }
  }

  private func validateZip(at zipURL: URL) throws {
    let fm = FileManager.default
    let size = Int64((try? fm.attributesOfItem(atPath: zipURL.path)[.size] as? NSNumber)?.int64Value ?? 0)
    guard size == Self.expectedZipBytes else {
      try? fm.removeItem(at: zipURL)
      try? fm.removeItem(at: resumeDataURL)
      throw NSError(domain: "LocalImageGen", code: 6, userInfo: [NSLocalizedDescriptionKey:
        "Downloaded file is incomplete (\(size) of \(Self.expectedZipBytes) bytes)"])
    }
    let handle = try FileHandle(forReadingFrom: zipURL)
    defer { try? handle.close() }
    let magic = handle.readData(ofLength: 4)
    guard magic == Data([0x50, 0x4B, 0x03, 0x04]) else {
      try? fm.removeItem(at: zipURL)
      throw NSError(domain: "LocalImageGen", code: 7, userInfo: [NSLocalizedDescriptionKey:
        "Downloaded file is not a zip archive (the server may have returned an error page)"])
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
