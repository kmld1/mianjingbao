import AppKit
import AVFoundation

// A status plus at most one final transcript cross the FFI boundary.
// No audio, partials, OS errors, or local paths are emitted.
typealias SpeechCallback = @convention(c) (UInt32, Int32, UnsafePointer<CChar>?) -> Void

@available(macOS 26.0, *)
@MainActor
private final class Microphone {
    static var active: Microphone?
    let id: UInt32
    let callback: SpeechCallback
    private var engine: AVAudioEngine?
    private var speech: LocalDictation?
    private var timer: Task<Void, Never>?
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    private var stopping = false

    init(_ id: UInt32, _ callback: @escaping SpeechCallback) {
        self.id = id
        self.callback = callback
    }

    private var current: Bool { Self.active === self }
    private var foreground: Bool {
        NSApp.isActive && NSApp.keyWindow?.isVisible == true && NSApp.keyWindow?.isMiniaturized == false
    }

    func observe(_ center: NotificationCenter, _ name: Notification.Name) {
        let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.end(5) }
        }
        observers.append((center, token))
    }

    func run(_ language: String) async {
        guard current, foreground else { end(5); return }
        do {
            let locale = try await LocalDictation.installedLocale(language)
            guard current, foreground else { end(5); return }
            guard await AVCaptureDevice.requestAccess(for: .audio) else { end(2); return }
            guard current, foreground else { end(5); return }
            guard AVCaptureDevice.default(for: .audio) != nil else { end(3); return }
            let engine = AVAudioEngine()
            let node = engine.inputNode
            let format = node.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { end(3); return }
            let session = try await LocalDictation(locale: locale, format: format)
            guard current, foreground else {
                await session.cancel()
                end(5)
                return
            }
            self.speech = session
            self.engine = engine
            observe(.default, NSApplication.willResignActiveNotification)
            observe(.default, NSWindow.didMiniaturizeNotification)
            observe(.default, NSWindow.willCloseNotification)
            observe(NSWorkspace.shared.notificationCenter, NSWorkspace.willSleepNotification)
            observe(.default, .AVAudioEngineConfigurationChange)
            let input = session.input
            node.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] audio, _ in
                do {
                    try input.append(audio)
                } catch {
                    Task { @MainActor in self?.end(3) }
                }
            }
            engine.prepare()
            try engine.start()
            callback(id, 1, nil)
            timer = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 120_000_000_000)
                if !Task.isCancelled { self?.stop() }
            }
            let text = try await session.text()
            guard current, foreground else { end(5); return }
            end(text.isEmpty ? 6 : 0, text: text)
        } catch DictationFailure.unavailable {
            end(4)
        } catch {
            end(3)
        }
    }

    private func releaseInput() {
        timer?.cancel()
        timer = nil
        if let input = engine {
            engine = nil
            input.stop()
            input.inputNode.removeTap(onBus: 0)
        }
    }

    func stop() {
        guard current, !stopping else { return }
        stopping = true
        releaseInput()
        guard let session = speech else { end(5); return }
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            if !Task.isCancelled { self?.end(6) }
        }
        Task {
            do { try await session.stop() } catch { self.end(3) }
        }
    }

    func end(_ status: Int32, text: String = "") {
        guard current else { return }
        Self.active = nil
        for (center, token) in observers { center.removeObserver(token) }
        observers.removeAll()
        releaseInput()
        if let session = speech {
            speech = nil
            if status != 0 { Task { await session.cancel() } }
        }
        text.withCString { callback(id, status, $0) }
    }
}

@_cdecl("mjb_speech_start")
func startSpeech(_ id: UInt32, _ english: Bool, _ callback: @escaping SpeechCallback) {
    DispatchQueue.main.async {
        if #available(macOS 26.0, *) {
            Microphone.active?.end(5)
            let session = Microphone(id, callback)
            Microphone.active = session
            Task { await session.run(english ? "en-US" : "zh-CN") }
        } else {
            callback(id, 4, nil)
        }
    }
}

@_cdecl("mjb_speech_stop")
func stopSpeech(_ id: UInt32, _ discard: Bool) {
    DispatchQueue.main.async {
        if #available(macOS 26.0, *), let session = Microphone.active, session.id == id {
            if discard { session.end(5) } else { session.stop() }
        }
    }
}
