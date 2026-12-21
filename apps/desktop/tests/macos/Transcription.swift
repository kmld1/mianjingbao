// Exercise the same conversion and transcription path as the microphone
// using only the synthetic fixture provided by the native test script.
import AVFoundation
import Foundation

@main
struct TranscriptionTest {
    static func main() async throws {
        guard #available(macOS 26.0, *), CommandLine.arguments.count == 4 else {
            throw DictationFailure.unavailable
        }
        let locale = try await LocalDictation.installedLocale(CommandLine.arguments[1])
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[2]))
        let engine = try await LocalDictation(locale: locale, format: file.processingFormat)
        async let result = engine.text()
        let audio = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096)!
        while file.framePosition < file.length {
            try file.read(into: audio)
            try engine.input.append(audio)
        }
        try await engine.stop()
        let output = try await result
        guard output.localizedCaseInsensitiveContains(CommandLine.arguments[3]) else {
            throw DictationFailure.input
        }
        print("Transcribed synthetic fixture", locale.identifier, output.count)
    }
}
