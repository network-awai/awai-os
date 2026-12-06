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
        if arguments.dropFirst().first == "--list-catalog" {
            runListCatalog(Array(arguments.dropFirst(2)))
        }
        if arguments.dropFirst().first == "--prepare-catalog" {
            runPrepareURL(Array(arguments.dropFirst(2)), forceCatalog: true)
        }
        if arguments.dropFirst().first == "--prepare-url" {
            runPrepareURL(Array(arguments.dropFirst(2)), forceCatalog: false)
        }
        if arguments.dropFirst().first == "--validate-image" {
            runValidateImage(Array(arguments.dropFirst(2)))
        }
        if arguments.dropFirst().first == "--probe-inference" {
            runProbeInference(Array(arguments.dropFirst(2)))
        }
        if arguments.dropFirst().first == "--sync-bridge" {
            runSyncBridge(Array(arguments.dropFirst(2)))
        }
        if arguments.dropFirst().first == "--validate-drive-storage" {
            runValidateDriveStorage(Array(arguments.dropFirst(2)))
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

    private static func runListCatalog(_ args: [String]) -> Never {
        var catalogURLString = ImageDownloader.defaultCatalogURLString
        var allowInsecureLocalhost = false
        var idx = 0

        if let first = args.first, !first.hasPrefix("--") {
            catalogURLString = first
            idx = 1
        }
        while idx < args.count {
            let flag = args[idx]
            switch flag {
            case "--allow-insecure-localhost":
                allowInsecureLocalhost = true
                idx += 1
            default:
                fputs("Usage: --list-catalog [CATALOG_URL] [--allow-insecure-localhost]\n", stderr)
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }

        let semaphore = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable {
            var result: Result<VMBuildCatalog, Error>?
        }
        let box = Box()

        Task.detached {
            do {
                let catalog = try await ImageDownloader.fetchCatalog(
                    urlString: catalogURLString,
                    allowInsecureLocalhost: allowInsecureLocalhost
                )
                box.result = .success(catalog)
            } catch {
                box.result = .failure(error)
            }
            semaphore.signal()
        }
        semaphore.wait()

        switch box.result {
        case let .success(catalog):
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                let data = try encoder.encode(catalog)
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
            fputs("バージョン一覧の取得が予期せず終了しました。\n", stderr)
            exit(1)
        }
    }

    private static func runPrepareURL(_ args: [String], forceCatalog: Bool) -> Never {
        let modeName = forceCatalog ? "--prepare-catalog" : "--prepare-url"
        let usage = "Usage: \(modeName) URL [--version-id ID] [--storage DIR] [--sha256 HEX] [--allow-insecure-localhost] [--qa-sdk]\n"
        guard let urlString = args.first, !urlString.hasPrefix("--") else {
            fputs(usage, stderr)
            exit(2)
        }
        var storageURL: URL?
        var expectedSHA256: String?
        var versionId: String?
        var allowInsecureLocalhost = false
        var fixture = false

        var idx = 1
        while idx < args.count {
            let flag = args[idx]
            switch flag {
            case "--version-id":
                guard idx + 1 < args.count else {
                    fputs("Missing value for --version-id\n", stderr)
                    exit(2)
                }
                versionId = args[idx + 1]
                idx += 2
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
                    fixture: fixture,
                    versionId: versionId,
                    forceCatalog: forceCatalog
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

    private static func runProbeInference(_ args: [String]) -> Never {
        var ports = InferenceBridge.defaultPorts
        var idx = 0
        while idx < args.count {
            let flag = args[idx]
            switch flag {
            case "--ports":
                guard idx + 1 < args.count else {
                    fputs("Usage: --probe-inference [--ports 11434,8080]\n", stderr)
                    fputs("Missing value for --ports\n", stderr)
                    exit(2)
                }
                do {
                    ports = try InferenceBridge.parsePortList(args[idx + 1], allowEmpty: false)
                } catch {
                    fputs("\(error.localizedDescription)\n", stderr)
                    exit(1)
                }
                idx += 2
            default:
                fputs("Usage: --probe-inference [--ports 11434,8080]\n", stderr)
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }

        let semaphore = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable {
            var result: Result<InferenceProbeReport, Error>?
        }
        let box = Box()

        Task.detached {
            do {
                let report = try await InferenceBridge.probeLocalEndpoints(ports: ports)
                box.result = .success(report)
            } catch {
                box.result = .failure(error)
            }
            semaphore.signal()
        }
        semaphore.wait()

        switch box.result {
        case let .success(report):
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
                let data = try encoder.encode(report)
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
            fputs("推論エンドポイントの検出が予期せず終了しました。\n", stderr)
            exit(1)
        }
    }

    private static func runSyncBridge(_ args: [String]) -> Never {
        let usage = "Usage: --sync-bridge ADB_SERIAL [--ports 11434,8080]\n"
        guard let serial = args.first, !serial.hasPrefix("--") else {
            fputs(usage, stderr)
            exit(2)
        }
        var ports = InferenceBridge.defaultPorts
        var idx = 1
        while idx < args.count {
            let flag = args[idx]
            switch flag {
            case "--ports":
                guard idx + 1 < args.count else {
                    fputs(usage, stderr)
                    fputs("Missing value for --ports\n", stderr)
                    exit(2)
                }
                do {
                    ports = try InferenceBridge.parsePortList(args[idx + 1], allowEmpty: false)
                } catch {
                    fputs("\(error.localizedDescription)\n", stderr)
                    exit(1)
                }
                idx += 2
            default:
                fputs(usage, stderr)
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }

        let semaphore = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable {
            var result: Result<BridgeSyncResult, Error>?
        }
        let box = Box()

        Task.detached {
            do {
                let syncResult = try await InferenceBridge.syncBridge(serial: serial, ports: ports)
                box.result = .success(syncResult)
            } catch {
                box.result = .failure(error)
            }
            semaphore.signal()
        }
        semaphore.wait()

        switch box.result {
        case let .success(syncResult):
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
                let data = try encoder.encode(syncResult)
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
            fputs("推論ブリッジの同期が予期せず終了しました。\n", stderr)
            exit(1)
        }
    }

    private static func runValidateDriveStorage(_ args: [String]) -> Never {
        let usage = "Usage: --validate-drive-storage PATH [--dry-run] [--qa-sdk]\n"
        guard let rawPath = args.first, !rawPath.hasPrefix("--") else {
            fputs(usage, stderr)
            exit(2)
        }
        var dryRun = false
        var fixture = false
        for flag in args.dropFirst() {
            switch flag {
            case "--dry-run":
                dryRun = true
            case "--qa-sdk":
                fixture = true
            default:
                fputs(usage, stderr)
                fputs("Unknown option: \(flag)\n", stderr)
                exit(2)
            }
        }

        do {
            let targetURL = URL(fileURLWithPath: rawPath, isDirectory: true)
            let report = try DriveStorage.prepareAndVerify(
                storageRoot: targetURL,
                fixture: fixture,
                createIfMissing: !dryRun,
                requireExistingRoot: true
            )
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            let data = try encoder.encode(report)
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
