import Foundation
import Metal

enum InferenceBridgeError: LocalizedError {
    case invalidPort(String)
    case nonLoopbackHost(String)
    case invalidADBSerial(String)
    case adbUnavailable
    case adbCommandFailed(command: String, detail: String)

    var errorDescription: String? {
        switch self {
        case let .invalidPort(raw):
            return "推論ブリッジのポート指定が不正です（\(raw)）。1024〜65535 の整数をカンマ区切りで指定してください。"
        case let .nonLoopbackHost(host):
            return "推論ブリッジはローカルループバック（127.0.0.1）のみ許可されています（拒否: \(host)）。"
        case let .invalidADBSerial(serial):
            return "ADB シリアル指定が不正です（\(serial)）。"
        case .adbUnavailable:
            return "adb が見つかりません。~/Library/Android/sdk/platform-tools/adb を確認してください。"
        case let .adbCommandFailed(command, detail):
            if detail.isEmpty {
                return "ADB コマンドの実行に失敗しました（\(command)）。"
            }
            return "ADB コマンドの実行に失敗しました（\(command)）: \(detail)"
        }
    }
}

struct HostGPUCapability: Codable, Equatable, Sendable {
    let hostGpu: String
    let metalAvailable: Bool
    let gpuName: String
    let hasUnifiedMemory: Bool
    let recommendedMaxWorkingSetGiB: Double
}

struct InferenceEndpointDescriptor: Codable, Equatable, Sendable, Identifiable {
    let name: String
    let protocolName: String
    let guestUrl: String
    let port: Int
    let reachable: Bool

    var id: Int { port }

    enum CodingKeys: String, CodingKey {
        case name
        case protocolName = "protocol"
        case guestUrl
        case port
        case reachable
    }
}

struct InferenceEndpointProbeDetail: Codable, Equatable, Sendable, Identifiable {
    let name: String
    let protocolName: String
    let guestUrl: String
    let port: Int
    let reachable: Bool
    let probePath: String?
    let detectedModels: [String]

    var id: Int { port }

    var descriptor: InferenceEndpointDescriptor {
        InferenceEndpointDescriptor(
            name: name,
            protocolName: protocolName,
            guestUrl: guestUrl,
            port: port,
            reachable: reachable
        )
    }

    enum CodingKeys: String, CodingKey {
        case name
        case protocolName = "protocol"
        case guestUrl
        case port
        case reachable
        case probePath
        case detectedModels
    }
}

struct GuestInferenceDescriptor: Codable, Equatable, Sendable {
    static let schemaVersion = "awai-vm-host-inference/v1"
    static let bridgeModeValue = "adb-reverse-loopback"
    static let guestFilePath = "/data/local/tmp/awai-host-inference.json"

    let schema: String
    let bridgeMode: String
    let hostGpu: String
    let endpoints: [InferenceEndpointDescriptor]
}

struct InferenceProbeReport: Codable, Equatable, Sendable {
    let schema: String
    let loopbackHost: String
    let hostGpuCapability: HostGPUCapability
    let endpoints: [InferenceEndpointProbeDetail]
    let descriptor: GuestInferenceDescriptor
}

struct BridgeSyncResult: Codable, Equatable, Sendable {
    let schema: String
    let adbSerial: String
    let forwardedPorts: [Int]
    let guestDescriptorPath: String
    let descriptor: GuestInferenceDescriptor
    let guestAwaiPackages: [String]
}

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // Fail-closed: loopback inference endpoints must never redirect elsewhere.
        completionHandler(nil)
    }
}

enum InferenceBridge {
    static let loopbackHost = "127.0.0.1"
    static let ollamaDefaultPort = 11434
    static let murakumoDefaultPort = 8080
    static let defaultPorts = [ollamaDefaultPort, murakumoDefaultPort]
    static let validPortRange = 1024...65535

    static let knownAwaiPackages: [String] = [
        "network.awai.home",
        "network.awai.store",
        "network.awai.itonami",
        "network.itonami.app",
        "network.awai.murakumo",
        "network.awai.drive",
        "network.awai.gaka",
        "network.itonami.dougaka",
        "network.itonami.syachi",
    ]

    static func validateLoopbackHost(_ host: String) throws {
        guard host == loopbackHost else {
            throw InferenceBridgeError.nonLoopbackHost(host)
        }
    }

    static func parsePortList(_ raw: String, allowEmpty: Bool = false) throws -> [Int] {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            if allowEmpty {
                return []
            }
            throw InferenceBridgeError.invalidPort("(空)")
        }

        var ports: [Int] = []
        var seen: Set<Int> = []
        for token in trimmed.split(separator: ",", omittingEmptySubsequences: false) {
            let item = token.trimmingCharacters(in: .whitespacesAndNewlines)
            if item.contains(":") || item.contains("/") {
                throw InferenceBridgeError.nonLoopbackHost(item)
            }
            guard !item.isEmpty,
                  item.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let value = Int(item),
                  validPortRange.contains(value) else {
                throw InferenceBridgeError.invalidPort(item.isEmpty ? "(空)" : item)
            }
            if seen.insert(value).inserted {
                ports.append(value)
            }
        }
        return ports
    }

    static func effectivePorts(customPortsRaw: String) throws -> [Int] {
        let custom = try parsePortList(customPortsRaw, allowEmpty: true)
        var combined = defaultPorts
        for port in custom where !combined.contains(port) {
            combined.append(port)
        }
        return combined
    }

    static func validateADBSerial(_ serial: String) throws -> String {
        let trimmed = serial.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.hasPrefix("-"),
              trimmed.range(of: #"^[A-Za-z0-9._:-]+$"#, options: .regularExpression) != nil else {
            throw InferenceBridgeError.invalidADBSerial(serial)
        }
        return trimmed
    }

    static func detectHostGPU() -> HostGPUCapability {
        if let device = MTLCreateSystemDefaultDevice() {
            let gib = (Double(device.recommendedMaxWorkingSetSize) / 1_073_741_824.0 * 100).rounded() / 100
            #if arch(arm64)
            let label = "Apple Silicon Metal"
            #else
            let label = "macOS Metal"
            #endif
            return HostGPUCapability(
                hostGpu: label,
                metalAvailable: true,
                gpuName: device.name,
                hasUnifiedMemory: device.hasUnifiedMemory,
                recommendedMaxWorkingSetGiB: gib
            )
        }
        return HostGPUCapability(
            hostGpu: "Software / Unavailable",
            metalAvailable: false,
            gpuName: "Metal 未検出",
            hasUnifiedMemory: false,
            recommendedMaxWorkingSetGiB: 0
        )
    }

    static func probeLocalEndpoints(ports: [Int] = defaultPorts) async throws -> InferenceProbeReport {
        try validateLoopbackHost(loopbackHost)
        guard !ports.isEmpty else {
            throw InferenceBridgeError.invalidPort("(空)")
        }
        for port in ports {
            guard validPortRange.contains(port) else {
                throw InferenceBridgeError.invalidPort(String(port))
            }
        }

        let gpu = detectHostGPU()
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 1.5
        config.timeoutIntervalForResource = 2.0
        config.connectionProxyDictionary = [:]
        let delegate = NoRedirectSessionDelegate()
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var results: [InferenceEndpointProbeDetail] = []
        results.reserveCapacity(ports.count)

        for port in ports {
            let detail = await probePort(port, session: session)
            results.append(detail)
        }

        let descriptor = GuestInferenceDescriptor(
            schema: GuestInferenceDescriptor.schemaVersion,
            bridgeMode: GuestInferenceDescriptor.bridgeModeValue,
            hostGpu: gpu.hostGpu,
            endpoints: results.map(\.descriptor)
        )

        return InferenceProbeReport(
            schema: GuestInferenceDescriptor.schemaVersion,
            loopbackHost: loopbackHost,
            hostGpuCapability: gpu,
            endpoints: results,
            descriptor: descriptor
        )
    }

    private static func probePort(_ port: Int, session: URLSession) async -> InferenceEndpointProbeDetail {
        if port == ollamaDefaultPort {
            if let (ok, models) = await probeHTTP(port: port, path: "/api/tags", session: session), ok {
                return InferenceEndpointProbeDetail(
                    name: "ollama",
                    protocolName: "ollama-openai",
                    guestUrl: "http://\(loopbackHost):\(port)",
                    port: port,
                    reachable: true,
                    probePath: "/api/tags",
                    detectedModels: models
                )
            }
            if let (ok, models) = await probeHTTP(port: port, path: "/v1/models", session: session), ok {
                return InferenceEndpointProbeDetail(
                    name: "ollama",
                    protocolName: "ollama-openai",
                    guestUrl: "http://\(loopbackHost):\(port)",
                    port: port,
                    reachable: true,
                    probePath: "/v1/models",
                    detectedModels: models
                )
            }
            return InferenceEndpointProbeDetail(
                name: "ollama",
                protocolName: "ollama-openai",
                guestUrl: "http://\(loopbackHost):\(port)",
                port: port,
                reachable: false,
                probePath: nil,
                detectedModels: []
            )
        }

        if port == murakumoDefaultPort {
            if let (ok, models) = await probeHTTP(port: port, path: "/v1/models", session: session), ok {
                return InferenceEndpointProbeDetail(
                    name: "murakumo-local",
                    protocolName: "openai-v1",
                    guestUrl: "http://\(loopbackHost):\(port)/v1",
                    port: port,
                    reachable: true,
                    probePath: "/v1/models",
                    detectedModels: models
                )
            }
            if let (ok, models) = await probeHTTP(port: port, path: "/health", session: session), ok {
                return InferenceEndpointProbeDetail(
                    name: "murakumo-local",
                    protocolName: "openai-v1",
                    guestUrl: "http://\(loopbackHost):\(port)/v1",
                    port: port,
                    reachable: true,
                    probePath: "/health",
                    detectedModels: models
                )
            }
            return InferenceEndpointProbeDetail(
                name: "murakumo-local",
                protocolName: "openai-v1",
                guestUrl: "http://\(loopbackHost):\(port)/v1",
                port: port,
                reachable: false,
                probePath: nil,
                detectedModels: []
            )
        }

        // Custom local port in 1024...65535: auto-classify Ollama vs OpenAI-compatible/llama-server.
        if let (ok, models) = await probeHTTP(port: port, path: "/api/tags", session: session), ok {
            return InferenceEndpointProbeDetail(
                name: "ollama-\(port)",
                protocolName: "ollama-openai",
                guestUrl: "http://\(loopbackHost):\(port)",
                port: port,
                reachable: true,
                probePath: "/api/tags",
                detectedModels: models
            )
        }
        if let (ok, models) = await probeHTTP(port: port, path: "/v1/models", session: session), ok {
            return InferenceEndpointProbeDetail(
                name: "murakumo-local-\(port)",
                protocolName: "openai-v1",
                guestUrl: "http://\(loopbackHost):\(port)/v1",
                port: port,
                reachable: true,
                probePath: "/v1/models",
                detectedModels: models
            )
        }
        if let (ok, models) = await probeHTTP(port: port, path: "/health", session: session), ok {
            return InferenceEndpointProbeDetail(
                name: "murakumo-local-\(port)",
                protocolName: "openai-v1",
                guestUrl: "http://\(loopbackHost):\(port)/v1",
                port: port,
                reachable: true,
                probePath: "/health",
                detectedModels: models
            )
        }
        return InferenceEndpointProbeDetail(
            name: "custom-\(port)",
            protocolName: "openai-v1",
            guestUrl: "http://\(loopbackHost):\(port)/v1",
            port: port,
            reachable: false,
            probePath: nil,
            detectedModels: []
        )
    }

    private static func probeHTTP(port: Int, path: String, session: URLSession) async -> (Bool, [String])? {
        var components = URLComponents()
        components.scheme = "http"
        components.host = loopbackHost
        components.port = port
        components.path = path
        guard let url = components.url else { return nil }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 1.5
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                return (false, [])
            }
            return (true, extractModelNames(from: data))
        } catch {
            return nil
        }
    }

    private static func extractModelNames(from data: Data) -> [String] {
        guard !data.isEmpty,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return []
        }
        // Ollama /api/tags -> { "models": [ { "name": "..." } ] }
        if let models = json["models"] as? [[String: Any]] {
            return models.compactMap { $0["name"] as? String }.prefix(16).map { $0 }
        }
        // OpenAI /v1/models -> { "data": [ { "id": "..." } ] }
        if let items = json["data"] as? [[String: Any]] {
            return items.compactMap { $0["id"] as? String }.prefix(16).map { $0 }
        }
        return []
    }

    static func resolveADBExecutable() throws -> URL {
        let files = FileManager.default
        let candidates = [
            Instance.sdk.appendingPathComponent("platform-tools/adb"),
            URL(fileURLWithPath: "/opt/homebrew/bin/adb"),
            URL(fileURLWithPath: "/usr/local/bin/adb"),
        ]
        for candidate in candidates where files.isExecutableFile(atPath: candidate.path) {
            return candidate
        }
        throw InferenceBridgeError.adbUnavailable
    }

    private struct CommandOutput {
        let exitCode: Int32
        let stdout: String
        let stderr: String
    }

    private static func runADB(
        executable: URL,
        arguments: [String],
        stdinData: Data? = nil
    ) throws -> CommandOutput {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe

        var stdinPipe: Pipe?
        if stdinData != nil {
            let pipe = Pipe()
            process.standardInput = pipe
            stdinPipe = pipe
        }

        try process.run()

        if let stdinData, let stdinPipe {
            stdinPipe.fileHandleForWriting.write(stdinData)
            try? stdinPipe.fileHandleForWriting.close()
        }

        let outData = stdoutPipe.fileHandleForReading.readDataToEndOfFile()
        let errData = stderrPipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()

        return CommandOutput(
            exitCode: process.terminationStatus,
            stdout: String(data: outData, encoding: .utf8) ?? "",
            stderr: String(data: errData, encoding: .utf8) ?? ""
        )
    }

    static func isADBDeviceReady(serial: String) -> Bool {
        guard let validSerial = try? validateADBSerial(serial),
              let adb = try? resolveADBExecutable(),
              let result = try? runADB(executable: adb, arguments: ["-s", validSerial, "get-state"]) else {
            return false
        }
        return result.exitCode == 0 && result.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "device"
    }

    static func listGuestAwaiPackages(serial: String) -> [String] {
        guard let validSerial = try? validateADBSerial(serial),
              let adb = try? resolveADBExecutable(),
              let result = try? runADB(
                  executable: adb,
                  arguments: ["-s", validSerial, "shell", "pm", "list", "packages"]
              ),
              result.exitCode == 0 else {
            return []
        }

        var found: [String] = []
        var seen: Set<String> = []
        for rawLine in result.stdout.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard line.hasPrefix("package:") else { continue }
            let pkg = String(line.dropFirst("package:".count))
            let isAwaiFamily = knownAwaiPackages.contains(pkg)
                || pkg.hasPrefix("network.awai.")
                || pkg.hasPrefix("network.itonami.")
            if isAwaiFamily, seen.insert(pkg).inserted {
                found.append(pkg)
            }
        }
        return found.sorted()
    }

    static func syncBridge(serial: String, ports: [Int] = defaultPorts) async throws -> BridgeSyncResult {
        let validSerial = try validateADBSerial(serial)
        let adb = try resolveADBExecutable()
        let probe = try await probeLocalEndpoints(ports: ports)

        // Verify device connectivity before mutating reverse rules.
        let stateOut = try runADB(executable: adb, arguments: ["-s", validSerial, "get-state"])
        guard stateOut.exitCode == 0,
              stateOut.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "device" else {
            let detail = (stateOut.stderr.isEmpty ? stateOut.stdout : stateOut.stderr)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            throw InferenceBridgeError.adbCommandFailed(
                command: "adb -s \(validSerial) get-state",
                detail: detail.isEmpty ? "デバイスが未接続です" : detail
            )
        }

        var forwarded: [Int] = []
        for port in ports {
            let spec = "tcp:\(port)"
            let out = try runADB(executable: adb, arguments: ["-s", validSerial, "reverse", spec, spec])
            guard out.exitCode == 0 else {
                let detail = (out.stderr.isEmpty ? out.stdout : out.stderr)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                throw InferenceBridgeError.adbCommandFailed(
                    command: "adb -s \(validSerial) reverse \(spec) \(spec)",
                    detail: detail
                )
            }
            forwarded.append(port)
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        var jsonData = try encoder.encode(probe.descriptor)
        jsonData.append(0x0A)

        let writeCmd = "cat > \(GuestInferenceDescriptor.guestFilePath) && chmod 0644 \(GuestInferenceDescriptor.guestFilePath)"
        let writeOut = try runADB(
            executable: adb,
            arguments: ["-s", validSerial, "shell", "-T", writeCmd],
            stdinData: jsonData
        )
        guard writeOut.exitCode == 0 else {
            let detail = (writeOut.stderr.isEmpty ? writeOut.stdout : writeOut.stderr)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            throw InferenceBridgeError.adbCommandFailed(
                command: "adb -s \(validSerial) shell write \(GuestInferenceDescriptor.guestFilePath)",
                detail: detail
            )
        }

        let packages = listGuestAwaiPackages(serial: validSerial)
        return BridgeSyncResult(
            schema: GuestInferenceDescriptor.schemaVersion,
            adbSerial: validSerial,
            forwardedPorts: forwarded,
            guestDescriptorPath: GuestInferenceDescriptor.guestFilePath,
            descriptor: probe.descriptor,
            guestAwaiPackages: packages
        )
    }

    static func removeBridge(serial: String, ports: [Int]) {
        guard let validSerial = try? validateADBSerial(serial),
              let adb = try? resolveADBExecutable() else {
            return
        }
        for port in ports where validPortRange.contains(port) {
            _ = try? runADB(
                executable: adb,
                arguments: ["-s", validSerial, "reverse", "--remove", "tcp:\(port)"]
            )
        }
    }
}
