import AVFoundation
import Speech

enum DictationFailure: Error {
    case unavailable, input, denied, cancelled
}

// Serial audio callback. Each tap buffer is converted into independently
// owned PCM before it is handed off to the analyzer. There is no audio file.
@available(macOS 26.0, *)
final class DictationInput: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let continuation: AsyncStream<AnalyzerInput>.Continuation

    init(from format: AVAudioFormat, to target: AVAudioFormat,
         continuation: AsyncStream<AnalyzerInput>.Continuation) throws {
        guard format.sampleRate > 0, format.channelCount > 0,
              let converter = AVAudioConverter(from: format, to: target)
        else { throw DictationFailure.input }
        self.converter = converter
        self.continuation = continuation
        converter.primeMethod = .none
    }

    func append(_ buffer: AVAudioPCMBuffer) throws {
        let target = converter.outputFormat
        let count = ceil(Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate)
        guard buffer.format == converter.inputFormat, count > 0, count < 1_000_000,
              let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(count))
        else { throw DictationFailure.input }
        var given = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, state in
            if given { state.pointee = .noDataNow; return nil }
            given = true
            state.pointee = .haveData
            return buffer
        }
        guard error == nil, status != .error else { throw DictationFailure.input }
        if converted.frameLength > 0,
           case .dropped = continuation.yield(AnalyzerInput(buffer: converted)) {
            throw DictationFailure.input
        }
    }
}

// Only use already installed language resources. Users with no matching
// assets can keep typing without a download or a network fallback.
@available(macOS 26.0, *)
final class LocalDictation {
    private let analyzer: SpeechAnalyzer
    private let transcriber: DictationTranscriber
    private let continuation: AsyncStream<AnalyzerInput>.Continuation
    let input: DictationInput

    static func installedLocale(_ tag: String) async throws -> Locale {
        let available = await DictationTranscriber.installedLocales
        guard let locale = available.first(where: {
            $0.identifier.replacingOccurrences(of: "_", with: "-") == tag
        }) else { throw DictationFailure.unavailable }
        return locale
    }

    init(locale: Locale, format: AVAudioFormat) async throws {
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
        else { throw DictationFailure.unavailable }
        let (sequence, continuation) = AsyncStream<AnalyzerInput>.makeStream(
            bufferingPolicy: .bufferingOldest(96))
        self.transcriber = module
        self.continuation = continuation
        self.input = try DictationInput(from: format, to: target, continuation: continuation)
        let analyzer = SpeechAnalyzer(modules: [module])
        self.analyzer = analyzer
        try await analyzer.prepareToAnalyze(in: target)
        try await analyzer.start(inputSequence: sequence)
    }

    func text() async throws -> String {
        var output = ""
        for try await result in transcriber.results where result.isFinal {
            output.append(String(result.text.characters))
        }
        return output.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func stop() async throws {
        continuation.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
    }

    func cancel() async {
        continuation.finish()
        await analyzer.cancelAndFinishNow()
    }
}
