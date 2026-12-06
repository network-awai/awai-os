import AppKit
import Foundation
import SwiftUI

@main
enum EntryPoint {
    static func main() {
        let arguments = CommandLine.arguments
        if arguments.dropFirst().first == "--check-forecast" {
            let forecast = Forecast(cpu: 4, memoryMiB: 3584, diskGiB: 8)
            print([1, 24, 720].map { forecast.netJPY(hours: $0) })
            return
        }
        if arguments.dropFirst().first == "--prepare-url" {
            runPrepareURL(Array(arguments.dropFirst(2)))
        }
        if arguments.dropFirst().first == "--validate-image" {
            runValidateImage(Array(arguments.dropFirst(2)))
        }
        guard let mode = arguments.dropFirst().first,
              mode == "--headless" || mode == "--qa-sdk" else {
            AwaiVMApp.main()
            return
        }
        guard arguments.count == 9, let disk = Int(arguments[4]), let cpu = Int(arguments[5]),
              let memory = Int(arguments[6]), let graphics = Graphics(rawValue: arguments[7]),
              let port = Int(arguments[8]), (5554...5584).contains(port), port.isMultiple(of: 2) else {
            fputs("Usage: \(mode) IMAGE STORAGE DISK_GIB CPU RAM_MIB GPU PORT\n", stderr)
            exit(2)
        }
        do {
            let vm = Instance(image: URL(fileURLWithPath: arguments[2]).resolvingSymlinksInPath(),
                              storage: URL(fileURLWithPath: arguments[3]).resolvingSymlinksInPath(),
                              cpu: cpu, ramMiB: memory, diskGiB: disk, gpu: graphics, fixture: mode == "--qa-sdk")
            let running = try vm.start(port: port, headless: true)
            running.process.waitUntilExit()
            exit(running.process.terminationStatus)
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }

    private static func runPrepareURL(_ args: [String]) -> Never {
        guard let urlString = args.first, !urlString.hasPrefix("--") else {
            fputs("Usage: --prepare-url URL [--storage DIR] [--sha256 HEX] [--allow-insecure-localhost] [--qa-sdk]\n", stderr)
            exit(2)
        }
        var storageURL: URL?
        var expectedSHA256: String?
        var allowInsecureLocalhost = false
        var fixture = false

        var idx = 1
        while idx < args.count {
            let flag = args[idx]
            switch flag {
            case "--storage":
                guard idx + 1 < args.count else {
                    fputs("Missing value for --storage\n", stderr)
                    exit(2)
                }
                storageURL = URL(fileURLWithPath: args[idx + 1], isDirectory: true)
                idx += 2
            case "--sha256":
                guard idx + 1 < args.count else {
                    fputs("Missing value for --sha256\n", stderr)
                    exit(2)
                }
                expectedSHA256 = args[idx + 1]
                idx += 2
            case "--allow-insecure-localhost":
                allowInsecureLocalhost = true
                idx += 1
            case "--qa-sdk":
                fixture = true
                idx += 1
            default:
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }

        let semaphore = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable {
            var result: Result<PreparedImage, Error>?
        }
        let box = Box()

        Task.detached {
            do {
                let prepared = try await ImageDownloader.prepare(
                    urlString: urlString,
                    expectedSHA256: expectedSHA256,
                    storageDirectory: storageURL,
                    allowInsecureLocalhost: allowInsecureLocalhost,
                    fixture: fixture
                )
                box.result = .success(prepared)
            } catch {
                box.result = .failure(error)
            }
            semaphore.signal()
        }
        semaphore.wait()

        switch box.result {
        case let .success(prepared):
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                let data = try encoder.encode(prepared)
                if let text = String(data: data, encoding: .utf8) {
                    print(text)
                }
                exit(0)
            } catch {
                fputs("\(error.localizedDescription)\n", stderr)
                exit(1)
            }
        case let .failure(error):
            fputs("\(error.localizedDescription)\n", stderr)
            exit(1)
        case .none:
            fputs("イメージ準備が予期せず終了しました。\n", stderr)
            exit(1)
        }
    }

    private static func runValidateImage(_ args: [String]) -> Never {
        guard let dir = args.first, !dir.hasPrefix("--") else {
            fputs("Usage: --validate-image DIR [--qa-sdk]\n", stderr)
            exit(2)
        }
        var fixture = false
        for flag in args.dropFirst() {
            if flag == "--qa-sdk" {
                fixture = true
            } else {
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }
        do {
            let resolved = URL(fileURLWithPath: dir, isDirectory: true).resolvingSymlinksInPath()
            let (api, tag) = try Instance.validateImage(at: resolved, fixture: fixture)
            let payload: [String: String] = [
                "apiLevel": api,
                "imagePath": resolved.path,
                "tagId": tag,
            ]
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            let data = try encoder.encode(payload)
            if let text = String(data: data, encoding: .utf8) {
                print(text)
            }
            exit(0)
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }
}

struct AwaiVMApp: App {
    var body: some Scene {
        Window("Awai VM", id: "manager") {
            LauncherView()
        }
        .windowResizability(.contentSize)
    }
}
