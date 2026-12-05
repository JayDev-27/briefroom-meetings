import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

// MARK: - JSON line output (flushed immediately for Node NDJSON reader)

private let stdoutLock = NSLock()
private func emit(_ payload: [String: Any]) {
    stdoutLock.lock()
    defer { stdoutLock.unlock() }
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
          var line = String(data: data, encoding: .utf8) else { return }
    line.append("\n")
    if let bytes = line.data(using: .utf8) {
        FileHandle.standardOutput.write(bytes)
    }
}

// MARK: - CLI options

struct Options {
    let outDir: URL
    let captureScreen: Bool
    let captureMic: Bool
    let captureSystem: Bool
    let threshold: Float
    let noPrompt: Bool
}

func parseOptions() -> Options? {
    let args = CommandLine.arguments
    var outPath: String?
    var screen = true
    var mic = true
    var system = true
    var threshold: Float = 0.006
    var noPrompt = ProcessInfo.processInfo.environment["BRIEFROOM_NO_TCC_PROMPT"] == "1"

    var index = 1
    while index < args.count {
        let key = args[index]
        guard index + 1 < args.count else { return nil }
        let value = args[index + 1]
        switch key {
        case "--out": outPath = value
        case "--screen": screen = value == "1" || value == "true"
        case "--mic": mic = value == "1" || value == "true"
        case "--system": system = value == "1" || value == "true"
        case "--threshold": threshold = max(0.001, Float(value) ?? 0.006)
        case "--no-prompt": noPrompt = value == "1" || value == "true"
        default: return nil
        }
        index += 2
    }
    guard let outPath, !outPath.isEmpty else { return nil }
    return Options(
        outDir: URL(fileURLWithPath: outPath, isDirectory: true),
        captureScreen: screen,
        captureMic: mic,
        captureSystem: system,
        threshold: threshold,
        noPrompt: noPrompt
    )
}

// MARK: - Energy-gated 16kHz mono PCM WAV chunker

final class AudioChunker: @unchecked Sendable {
    private let speaker: String
    private let prefix: String
    private let outDir: URL
    private let startedAt: Date
    private let threshold: Float
    private let sampleRate = 16_000
    private let preRollLimit = 6_400       // 0.4s pre-roll so initial syllables aren't clipped
    private let minActiveSamples = 6_400   // 0.4s minimum speech chunk
    private let silenceFlushLimit = 14_400 // 0.9s silence ends an utterance
    private let maxChunkSamples = 192_000  // 12.0s max chunk length

    private let lock = NSLock()
    private var preRoll: [Int16] = []
    private var active: [Int16] = []
    private var isSpeaking = false
    private var silentSamples = 0
    private var speechSamples = 0
    private var chunkStartSeconds: Double = 0
    private var sequence = 0

    init(speaker: String, prefix: String, outDir: URL, startedAt: Date, threshold: Float) {
        self.speaker = speaker
        self.prefix = prefix
        self.outDir = outDir
        self.startedAt = startedAt
        self.threshold = threshold
    }

    func append(floatSamples: UnsafePointer<Float>, count: Int) {
        guard count > 0 else { return }
        var sumSquares: Float = 0
        var pcm = [Int16](repeating: 0, count: count)
        for i in 0..<count {
            let clamped = max(-1.0, min(1.0, floatSamples[i]))
            sumSquares += clamped * clamped
            pcm[i] = Int16(clamped * 32767.0)
        }
        let rms = sqrt(sumSquares / Float(count))
        let nowSeconds = max(0, Date().timeIntervalSince(startedAt))

        lock.lock()
        defer { lock.unlock() }

        if rms >= threshold {
            if !isSpeaking {
                isSpeaking = true
                let preRollDuration = Double(preRoll.count) / Double(sampleRate)
                let frameDuration = Double(count) / Double(sampleRate)
                chunkStartSeconds = max(0, nowSeconds - preRollDuration - frameDuration)
                active = preRoll
                preRoll.removeAll(keepingCapacity: true)
                silentSamples = 0
                speechSamples = 0
            }
            active.append(contentsOf: pcm)
            speechSamples += count
            silentSamples = 0
            if active.count >= maxChunkSamples {
                flushLocked()
            }
        } else if isSpeaking {
            active.append(contentsOf: pcm)
            silentSamples += count
            if silentSamples >= silenceFlushLimit || active.count >= maxChunkSamples {
                flushLocked()
            }
        } else {
            preRoll.append(contentsOf: pcm)
            if preRoll.count > preRollLimit {
                preRoll.removeFirst(preRoll.count - preRollLimit)
            }
        }
    }

    func flush() {
        lock.lock()
        defer { lock.unlock() }
        flushLocked()
    }

    private func flushLocked() {
        defer {
            active.removeAll(keepingCapacity: true)
            isSpeaking = false
            silentSamples = 0
            speechSamples = 0
        }
        guard speechSamples >= minActiveSamples, !active.isEmpty else { return }
        sequence += 1
        let filename = String(format: "%@-%05d.wav", prefix, sequence)
        let target = outDir.appendingPathComponent(filename)
        let temp = outDir.appendingPathComponent(".\(filename).tmp")
        let wav = buildWav(samples: active, sampleRate: sampleRate)
        do {
            try wav.write(to: temp, options: .atomic)
            try FileManager.default.moveItem(at: temp, to: target)
            let duration = Double(active.count) / Double(sampleRate)
            emit([
                "type": "audio",
                "speaker": speaker,
                "path": target.path,
                "start": (chunkStartSeconds * 1000).rounded() / 1000,
                "duration": (duration * 1000).rounded() / 1000
            ])
        } catch {
            try? FileManager.default.removeItem(at: temp)
        }
    }

    private func buildWav(samples: [Int16], sampleRate: Int) -> Data {
        let dataBytes = UInt32(samples.count * 2)
        let riffSize = UInt32(36) + dataBytes
        var header = Data(capacity: 44 + Int(dataBytes))
        func appendLE<T: FixedWidthInteger>(_ value: T) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { header.append(contentsOf: $0) }
        }
        header.append("RIFF".data(using: .ascii)!)
        appendLE(riffSize)
        header.append("WAVE".data(using: .ascii)!)
        header.append("fmt ".data(using: .ascii)!)
        appendLE(UInt32(16))
        appendLE(UInt16(1))
        appendLE(UInt16(1))
        appendLE(UInt32(sampleRate))
        appendLE(UInt32(sampleRate * 2))
        appendLE(UInt16(2))
        appendLE(UInt16(16))
        header.append("data".data(using: .ascii)!)
        appendLE(dataBytes)
        samples.withUnsafeBufferPointer { ptr in
            if let base = ptr.baseAddress {
                header.append(UnsafeBufferPointer(start: UnsafeRawPointer(base).assumingMemoryBound(to: UInt8.self), count: Int(dataBytes)))
            }
        }
        return header
    }
}

// MARK: - ScreenCaptureKit Delegate (System Audio + Screen Frames)

final class StreamHandler: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let systemChunker: AudioChunker?
    private let captureScreen: Bool
    private let outDir: URL
    private let startedAt: Date
    private var lastFrameAt: Double = -10
    private var frameSeq = 0
    private let frameLock = NSLock()
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let targetAudioFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
    private var audioConverter: AVAudioConverter?
    private var converterSourceRate: Double = 0
    private var converterSourceChannels: AVAudioChannelCount = 0
    private var converterSourceCommonFormat: AVAudioCommonFormat = .otherFormat
    private var converterSourceInterleaved = false
    private let onError: @Sendable (Error) -> Void

    init(systemChunker: AudioChunker?, captureScreen: Bool, outDir: URL, startedAt: Date, onError: @escaping @Sendable (Error) -> Void) {
        self.systemChunker = systemChunker
        self.captureScreen = captureScreen
        self.outDir = outDir
        self.startedAt = startedAt
        self.onError = onError
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        onError(error)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard CMSampleBufferIsValid(sampleBuffer) else { return }
        switch type {
        case .audio:
            handleAudio(sampleBuffer)
        case .screen:
            if captureScreen {
                handleScreen(sampleBuffer)
            }
        default:
            break
        }
    }

    private func handleAudio(_ sampleBuffer: CMSampleBuffer) {
        guard let systemChunker,
              let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else { return }
        let frameCount = CMSampleBufferGetNumSamples(sampleBuffer)
        guard frameCount > 0 else { return }
        let asbd = asbdPtr.pointee
        let channels = max(1, Int(asbd.mChannelsPerFrame))
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0
        let bits = Int(asbd.mBitsPerChannel)

        let commonFormat: AVAudioCommonFormat
        if isFloat && bits == 32 {
            commonFormat = .pcmFormatFloat32
        } else if !isFloat && bits == 16 {
            commonFormat = .pcmFormatInt16
        } else if !isFloat && bits == 32 {
            commonFormat = .pcmFormatInt32
        } else {
            return
        }

        let bufferListSize = MemoryLayout<AudioBufferList>.size + max(0, (isNonInterleaved ? channels : 1) - 1) * MemoryLayout<AudioBuffer>.size
        let ablRaw = UnsafeMutableRawPointer.allocate(byteCount: bufferListSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { ablRaw.deallocate() }
        let ablPtr = ablRaw.assumingMemoryBound(to: AudioBufferList.self)
        var blockBuffer: CMBlockBuffer?
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: bufferListSize,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return }

        // Fast path: already 16kHz Float32 mono
        if commonFormat == .pcmFormatFloat32 && channels == 1 && abs(asbd.mSampleRate - 16_000) < 1.0 {
            let buf = ablPtr.pointee.mBuffers
            if let rawData = buf.mData, buf.mDataByteSize > 0 {
                let count = Int(buf.mDataByteSize) / MemoryLayout<Float>.size
                systemChunker.append(floatSamples: rawData.assumingMemoryBound(to: Float.self), count: count)
            }
            return
        }

        guard let sourceFormat = AVAudioFormat(
            commonFormat: commonFormat,
            sampleRate: asbd.mSampleRate,
            channels: AVAudioChannelCount(channels),
            interleaved: !isNonInterleaved
        ) else { return }

        if audioConverter == nil
            || converterSourceRate != asbd.mSampleRate
            || converterSourceChannels != AVAudioChannelCount(channels)
            || converterSourceCommonFormat != commonFormat
            || converterSourceInterleaved != !isNonInterleaved {
            audioConverter = AVAudioConverter(from: sourceFormat, to: targetAudioFormat)
            converterSourceRate = asbd.mSampleRate
            converterSourceChannels = AVAudioChannelCount(channels)
            converterSourceCommonFormat = commonFormat
            converterSourceInterleaved = !isNonInterleaved
        }
        guard let converter = audioConverter,
              let inputBuffer = AVAudioPCMBuffer(pcmFormat: sourceFormat, bufferListNoCopy: ablPtr, deallocator: nil) else { return }

        let ratio = 16_000.0 / max(1.0, asbd.mSampleRate)
        let capacity = AVAudioFrameCount(max(1, Int(ceil(Double(frameCount) * ratio)) + 16))
        guard let converted = AVAudioPCMBuffer(pcmFormat: targetAudioFormat, frameCapacity: capacity) else { return }
        var provided = false
        var convError: NSError?
        let convStatus = converter.convert(to: converted, error: &convError) { _, outStatus in
            if provided {
                outStatus.pointee = .noDataNow
                return nil
            }
            provided = true
            outStatus.pointee = .haveData
            return inputBuffer
        }
        if convStatus != .error, convError == nil, converted.frameLength > 0,
           let channelData = converted.floatChannelData?[0] {
            systemChunker.append(floatSamples: channelData, count: Int(converted.frameLength))
        }
    }

    private func handleScreen(_ sampleBuffer: CMSampleBuffer) {
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let statusRaw = attachments.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: statusRaw),
           status != .complete {
            return
        }
        let nowSeconds = max(0, Date().timeIntervalSince(startedAt))
        frameLock.lock()
        if nowSeconds - lastFrameAt < 2.0 {
            frameLock.unlock()
            return
        }
        lastFrameAt = nowSeconds
        frameSeq += 1
        let seq = frameSeq
        frameLock.unlock()

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let extent = ciImage.extent
        guard extent.width > 4, extent.height > 4,
              let cgImage = ciContext.createCGImage(ciImage, from: extent) else { return }

        let filename = String(format: "frame-%05d.png", seq)
        let target = outDir.appendingPathComponent(filename)
        let temp = outDir.appendingPathComponent(".\(filename).tmp")
        guard let dest = CGImageDestinationCreateWithURL(temp as CFURL, UTType.png.identifier as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(dest, cgImage, nil)
        guard CGImageDestinationFinalize(dest) else {
            try? FileManager.default.removeItem(at: temp)
            return
        }
        do {
            try FileManager.default.moveItem(at: temp, to: target)
            emit([
                "type": "frame",
                "path": target.path,
                "seconds": (nowSeconds * 1000).rounded() / 1000
            ])
        } catch {
            try? FileManager.default.removeItem(at: temp)
        }
    }
}

// MARK: - Microphone Capture via AVAudioEngine

final class MicCapture: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let chunker: AudioChunker

    init(chunker: AudioChunker) {
        self.chunker = chunker
    }

    func start(noPrompt: Bool) async throws {
        var auth = AVCaptureDevice.authorizationStatus(for: .audio)
        if auth == .notDetermined && !noPrompt {
            _ = await AVCaptureDevice.requestAccess(for: .audio)
            auth = AVCaptureDevice.authorizationStatus(for: .audio)
        }
        if auth == .denied || auth == .restricted {
            throw NSError(domain: "BriefroomCapture", code: 2, userInfo: [NSLocalizedDescriptionKey: "Microphone access denied."])
        }
        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.channelCount > 0, inputFormat.sampleRate > 0 else {
            throw NSError(domain: "BriefroomCapture", code: 3, userInfo: [NSLocalizedDescriptionKey: "No active microphone input device."])
        }
        guard let targetFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            throw NSError(domain: "BriefroomCapture", code: 4, userInfo: [NSLocalizedDescriptionKey: "Could not initialize microphone converter."])
        }
        let chunker = self.chunker
        input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { buffer, _ in
            let ratio = 16_000.0 / inputFormat.sampleRate
            let capacity = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 16))
            guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
            var provided = false
            var convError: NSError?
            let status = converter.convert(to: converted, error: &convError) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }
            if status != .error, convError == nil, converted.frameLength > 0,
               let channelData = converted.floatChannelData?[0] {
                chunker.append(floatSamples: channelData, count: Int(converted.frameLength))
            }
        }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        chunker.flush()
    }
}

// MARK: - Main Coordinator

@main
struct BriefroomCaptureApp {
    static func main() async {
        guard let options = parseOptions() else {
            emit(["type": "error", "code": "invalid_args", "message": "Usage: briefroom-capture --out <dir> [--screen 0|1] [--mic 0|1] [--system 0|1]"])
            Foundation.exit(2)
        }
        do {
            try FileManager.default.createDirectory(at: options.outDir, withIntermediateDirectories: true)
        } catch {
            emit(["type": "error", "code": "io_error", "message": "Could not create capture directory."])
            Foundation.exit(1)
        }

        let startedAt = Date()
        let systemChunker = options.captureSystem
            ? AudioChunker(speaker: "Call audio", prefix: "sys", outDir: options.outDir, startedAt: startedAt, threshold: options.threshold)
            : nil
        let micChunker = options.captureMic
            ? AudioChunker(speaker: "You", prefix: "mic", outDir: options.outDir, startedAt: startedAt, threshold: options.threshold)
            : nil

        var scStream: SCStream?
        var streamHandler: StreamHandler?
        let sampleQueue = DispatchQueue(label: "app.briefroom.capture.samples", qos: .userInitiated)

        if options.captureSystem || options.captureScreen {
            if !CGPreflightScreenCaptureAccess() {
                if !options.noPrompt {
                    _ = CGRequestScreenCaptureAccess()
                }
                if !CGPreflightScreenCaptureAccess() {
                    emit([
                        "type": "error",
                        "code": "permission_denied",
                        "message": "Grant Screen & System Audio Recording access in System Settings > Privacy & Security, then start capture again."
                    ])
                    Foundation.exit(1)
                }
            }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                guard let display = content.displays.first else {
                    emit(["type": "error", "code": "no_display", "message": "No active display found for local capture."])
                    Foundation.exit(1)
                }
                let selfPid = getpid()
                let excluded = content.applications.filter {
                    $0.processID == selfPid || $0.bundleIdentifier == "app.briefroom.desktop"
                }
                let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
                let config = SCStreamConfiguration()
                config.capturesAudio = options.captureSystem
                config.excludesCurrentProcessAudio = true
                config.sampleRate = 16_000
                config.channelCount = 1
                if options.captureScreen {
                    let maxW = 1280.0
                    let maxH = 720.0
                    let scale = min(1.0, min(maxW / Double(display.width), maxH / Double(display.height)))
                    config.width = max(2, Int((Double(display.width) * scale).rounded()) & ~1)
                    config.height = max(2, Int((Double(display.height) * scale).rounded()) & ~1)
                    config.minimumFrameInterval = CMTime(value: 2, timescale: 1)
                    config.pixelFormat = kCVPixelFormatType_32BGRA
                    config.showsCursor = false
                } else {
                    config.width = 2
                    config.height = 2
                    config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
                }

                let handler = StreamHandler(
                    systemChunker: systemChunker,
                    captureScreen: options.captureScreen,
                    outDir: options.outDir,
                    startedAt: startedAt
                ) { error in
                    emit(["type": "error", "code": "stream_stopped", "message": error.localizedDescription])
                }
                streamHandler = handler
                let stream = SCStream(filter: filter, configuration: config, delegate: handler)
                if options.captureSystem {
                    try stream.addStreamOutput(handler, type: .audio, sampleHandlerQueue: sampleQueue)
                }
                if options.captureScreen {
                    try stream.addStreamOutput(handler, type: .screen, sampleHandlerQueue: sampleQueue)
                }
                try await stream.startCapture()
                scStream = stream
            } catch {
                emit([
                    "type": "error",
                    "code": "permission_denied",
                    "message": "Screen & System Audio Recording could not start: \(error.localizedDescription)"
                ])
                Foundation.exit(1)
            }
        }

        var micActive = false
        var micCapture: MicCapture?
        if let micChunker {
            let capture = MicCapture(chunker: micChunker)
            do {
                try await capture.start(noPrompt: options.noPrompt)
                micCapture = capture
                micActive = true
            } catch {
                emit(["type": "warning", "code": "mic_unavailable", "message": error.localizedDescription])
            }
        }

        let stopSemaphore = DispatchSemaphore(value: 0)
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)
        let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
        let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
        termSource.setEventHandler { stopSemaphore.signal() }
        intSource.setEventHandler { stopSemaphore.signal() }
        termSource.resume()
        intSource.resume()

        emit([
            "type": "ready",
            "screen": options.captureScreen,
            "mic": micActive,
            "system": options.captureSystem
        ])

        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async {
                stopSemaphore.wait()
                continuation.resume()
            }
        }

        if let stream = scStream {
            try? await stream.stopCapture()
        }
        _ = streamHandler
        micCapture?.stop()
        systemChunker?.flush()
        emit(["type": "stopped"])
        Foundation.exit(0)
    }
}
