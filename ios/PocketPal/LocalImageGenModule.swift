import Foundation
import React
import UIKit
import SSZipArchive
import StableDiffusion
import CoreML

@objc(LocalImageGenModule)
class LocalImageGenModule: RCTEventEmitter {
  @objc override static func requiresMainQueueSetup() -> Bool { false }
  private var hasListeners = false
  override func supportedEvents() -> [String]! { ["LocalImageGenDownloadProgress"] }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }
  private func emitProgress(downloaded: Int64) {
    guard hasListeners else { return }
    sendEvent(withName: "LocalImageGenDownloadProgress", body: [
      "downloadedBytes": downloaded, "totalBytes": Self.expectedZipBytes])
  }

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
    resolve(["ready": ready, "sizeBytes": size, "path": resourcesDir.path, "partialBytes": fileSize(at: partialURL), "totalBytes": Self.expectedZipBytes])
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
              // 401/403 means a stale signed CDN link: reissue immediately
              // against the original resolve URL (fresh redirect/signature),
              // keeping the partial file for a manual Range resume.
              let code = (error as NSError).code
              if attempt < 4 && code != 401 && code != 403 {
                Thread.sleep(forTimeInterval: Double(attempt) * 2)
              }
            }
          }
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
        let ok = SSZipArchive.unzipFile(atPath: zipURL.path, toDestination: staging.path, preserveAttributes: true, overwrite: true, password: nil, error: &unzipError, delegate: nil)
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
        try? fm.removeItem(at: self.partialURL)
        try? fm.removeItem(at: self.resumeDataURL)
        try? fm.removeItem(at: self.resumeTimestampURL)
        resolve(["ready": fm.fileExists(atPath: self.resourcesDir.appendingPathComponent("Unet.mlmodelc").path)])
      } catch { reject("download_failed", error.localizedDescription, error) }
    }
  }

  private var resumeDataURL: URL { modelDir.appendingPathComponent("model.resume") }
  private var resumeTimestampURL: URL { modelDir.appendingPathComponent("model.resume.time") }
  private var partialURL: URL { modelDir.appendingPathComponent("model.zip.partial") }

  /// Legacy URLSession resume data embeds the signed Hugging Face CDN URL,
  /// which expires after ~1 hour; resuming with it then fails with HTTP 403
  /// forever because the original resolve URL is never retried. Discard it
  /// (anything older than 45 minutes, or with no recorded timestamp, is
  /// certainly stale) and resume manually instead: keep the partial bytes
  /// on disk and send a Range request to the original resolve URL, which
  /// redirects to a freshly signed CDN link every time.
  private func discardLegacyResumeData() {
    let fm = FileManager.default
    guard fm.fileExists(atPath: resumeDataURL.path) else { return }
    let savedAt = (try? String(contentsOf: resumeTimestampURL, encoding: .utf8))
      .flatMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
    let age = savedAt.map { Date().timeIntervalSince1970 - $0 } ?? .infinity
    // Fresh or stale, the embedded signed URL is never reused again.
    _ = age > 45 * 60
    try? fm.removeItem(at: resumeDataURL)
    try? fm.removeItem(at: resumeTimestampURL)
  }

  private func fileSize(at url: URL) -> Int64 {
    Int64((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0)
  }

  /// Streams the ~916 MB archive to a partial file on disk (never loads it
  /// into memory). Always requests the original resolve URL so Hugging Face
  /// issues a fresh signed CDN link; resumes with a manual Range header
  /// from the partial file size and validates the 206 Content-Range.
  private func downloadZip(from url: URL, to zipURL: URL) throws {
    discardLegacyResumeData()
    let fm = FileManager.default
    var offset = fileSize(at: partialURL)
    if offset > Self.expectedZipBytes {
      try? fm.removeItem(at: partialURL)
      offset = 0
    }
    if offset == Self.expectedZipBytes {
      try? fm.removeItem(at: zipURL)
      try fm.moveItem(at: partialURL, to: zipURL)
      return
    }
    var request = URLRequest(url: url)
    request.setValue("SeeAi/1.0 (iOS)", forHTTPHeaderField: "User-Agent")
    if offset > 0 {
      request.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range")
    }
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 3600
    config.waitsForConnectivity = true
    emitProgress(downloaded: offset)
    let delegate = PartialDownloadDelegate(
      partialURL: partialURL, offset: offset, expectedBytes: Self.expectedZipBytes,
      onProgress: { [weak self] downloaded in self?.emitProgress(downloaded: downloaded) })
    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    session.dataTask(with: request).resume()
    delegate.semaphore.wait()
    if delegate.shouldDeletePartial { try? fm.removeItem(at: partialURL) }
    if let error = delegate.resultError { throw error }
    let size = fileSize(at: partialURL)
    guard size == Self.expectedZipBytes else {
      // Partial file is kept; the next attempt Range-resumes from here.
      throw NSError(domain: "LocalImageGen", code: 6, userInfo: [NSLocalizedDescriptionKey:
        "Downloaded file is incomplete (\(size) of \(Self.expectedZipBytes) bytes)"])
    }
    try? fm.removeItem(at: zipURL)
    try fm.moveItem(at: partialURL, to: zipURL)
  }

  private func validateZip(at zipURL: URL) throws {
    let fm = FileManager.default
    let size = Int64((try? fm.attributesOfItem(atPath: zipURL.path)[.size] as? NSNumber)?.int64Value ?? 0)
    guard size == Self.expectedZipBytes else {
      try? fm.removeItem(at: zipURL)
      try? fm.removeItem(at: partialURL)
      try? fm.removeItem(at: resumeDataURL)
      try? fm.removeItem(at: resumeTimestampURL)
      throw NSError(domain: "LocalImageGen", code: 6, userInfo: [NSLocalizedDescriptionKey:
        "Downloaded file is incomplete (\(size) of \(Self.expectedZipBytes) bytes)"])
    }
    let handle = try FileHandle(forReadingFrom: zipURL)
    defer { try? handle.close() }
    let magic = handle.readData(ofLength: 4)
    guard magic == Data([0x50, 0x4B, 0x03, 0x04]) else {
      try? fm.removeItem(at: zipURL)
      try? fm.removeItem(at: partialURL)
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
        cfg.schedulerType = StableDiffusionScheduler.dpmSolverMultistepScheduler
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

/// Appends a download response body to the partial file, validating the
/// HTTP status and, for 206 responses, that Content-Range starts exactly
/// at the partial size and totals the expected archive size. Any non-2xx
/// (especially 401/403 from an expired signed link) fails immediately so
/// the caller reissues against the original resolve URL; the partial
/// bytes are kept for the next Range attempt.
private final class PartialDownloadDelegate: NSObject, URLSessionDataDelegate {
  let semaphore = DispatchSemaphore(value: 0)
  private(set) var resultError: Error?
  private(set) var shouldDeletePartial = false
  private let partialURL: URL
  private var offset: Int64
  private let expectedBytes: Int64
  private var handle: FileHandle?
  private var finishedOK = false
  private let onProgress: (Int64) -> Void
  private var lastReported: Int64 = -1
  private var lastReportTime = Date.distantPast

  init(partialURL: URL, offset: Int64, expectedBytes: Int64,
       onProgress: @escaping (Int64) -> Void = { _ in }) {
    self.partialURL = partialURL
    self.offset = offset
    self.expectedBytes = expectedBytes
    self.onProgress = onProgress
  }

  private func fail(_ error: Error, deletePartial: Bool = false) {
    if resultError == nil { resultError = error }
    if deletePartial { shouldDeletePartial = true }
  }

  private func httpError(_ status: Int) -> Error {
    NSError(domain: "LocalImageGen", code: status, userInfo: [NSLocalizedDescriptionKey:
      "Server returned HTTP \(status)"])
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                  didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    guard let http = response as? HTTPURLResponse else {
      fail(NSError(domain: "LocalImageGen", code: 5, userInfo: [NSLocalizedDescriptionKey:
        "Download finished without an HTTP response"]))
      completionHandler(.cancel)
      return
    }
    let fm = FileManager.default
    switch http.statusCode {
    case 200:
      // Full body (fresh download, or the server ignored our Range):
      // restart the partial file from zero and validate the length.
      if response.expectedContentLength > 0 && response.expectedContentLength != expectedBytes {
        fail(NSError(domain: "LocalImageGen", code: 6, userInfo: [NSLocalizedDescriptionKey:
          "Server offered \(response.expectedContentLength) bytes, expected \(expectedBytes)"]),
          deletePartial: true)
        completionHandler(.cancel)
        return
      }
      offset = 0
      onProgress(0)
      try? fm.removeItem(at: partialURL)
      fm.createFile(atPath: partialURL.path, contents: nil)
    case 206:
      // Validate Content-Range: bytes <start>-<end>/<total>
      let header = http.value(forHTTPHeaderField: "Content-Range") ?? ""
      let halves = header.replacingOccurrences(of: "bytes ", with: "")
        .split(separator: "/", maxSplits: 1)
      let start = halves.first.flatMap { Int64($0.split(separator: "-").first ?? "") }
      let total = halves.count == 2 ? Int64(halves[1]) : nil
      guard start == offset, total == nil || total == expectedBytes else {
        fail(NSError(domain: "LocalImageGen", code: 8, userInfo: [NSLocalizedDescriptionKey:
          "Resume range mismatch (\(header)); partial download cleared, tap Download again"]),
          deletePartial: true)
        completionHandler(.cancel)
        return
      }
      if !fm.fileExists(atPath: partialURL.path) {
        fm.createFile(atPath: partialURL.path, contents: nil)
      }
    case 416:
      // Range not satisfiable: complete only if we already hold it all.
      if offset == expectedBytes {
        finishedOK = true
      } else {
        fail(httpError(416), deletePartial: true)
      }
      completionHandler(.cancel)
      return
    default:
      // Includes 401/403 from an expired signed CDN link. Fail now; the
      // caller retries against the original resolve URL for a fresh link,
      // keeping the partial file for Range resume.
      fail(httpError(http.statusCode))
      completionHandler(.cancel)
      return
    }
    do {
      handle = try FileHandle(forWritingTo: partialURL)
      try handle?.seekToEnd()
    } catch {
      fail(error)
      completionHandler(.cancel)
      return
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    handle?.write(data)
    offset += Int64(data.count)
    // Throttle progress events to ~4/sec or every 4 MB.
    if offset - lastReported >= 4_000_000 || Date().timeIntervalSince(lastReportTime) >= 0.25 {
      lastReported = offset
      lastReportTime = Date()
      onProgress(offset)
    }
    if offset > expectedBytes {
      fail(NSError(domain: "LocalImageGen", code: 6, userInfo: [NSLocalizedDescriptionKey:
        "Downloaded more than the expected \(expectedBytes) bytes"]), deletePartial: true)
      dataTask.cancel()
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    try? handle?.close()
    handle = nil
    if resultError == nil && !finishedOK, let error {
      resultError = error
    }
    semaphore.signal()
  }
}
