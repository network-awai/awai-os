import Foundation
import Metal

enum VulkanICD: String, CaseIterable, Codable, Sendable {
    case moltenvk = "moltenvk"
    case kosmickrisp = "kosmickrisp"
    case automatic = "auto"

    static let defaultICD: VulkanICD = .moltenvk

    var title: String {
        switch self {
        case .moltenvk: "MoltenVK（推奨・Metal 最適化）"
        case .kosmickrisp: "KosmicKrisp（Mesa / Metal 4）"
        case .automatic: "Emulator 自動選択"
        }
    }
}

enum GuestGPUError: LocalizedError {
    case invalidADBSerial(String)
    case invalidVulkanICD(String)
    case invalidGraphicsMode(String)
    case adbUnavailable
    case adbCommandFailed(command: String, detail: String)

    var errorDescription: String? {
        switch self {
        case let .invalidADBSerial(serial):
            return "ADB シリアル指定が不正です（\(serial)）。"
        case let .invalidVulkanICD(raw):
            return "Vulkan ICD 指定が不正です（\(raw)）。moltenvk / kosmickrisp / auto のいずれかを指定してください。"
        case let .invalidGraphicsMode(raw):
            return "描画モード指定が不正です（\(raw)）。host / auto / swiftshader_indirect のいずれかを指定してください。"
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

struct EmulatorVulkanSupport: Codable, Equatable, Sendable {
    let vulkanDirectoryPath: String
    let vulkanLoaderAvailable: Bool
    let moltenVKAvailable: Bool
    let kosmicKrispAvailable: Bool
    let requestedICD: String
    let effectiveICD: String
    let fallbackApplied: Bool
    let icdEnvironmentValue: String?
}

struct GuestVulkanLaunchConfiguration: Codable, Equatable, Sendable {
    let graphicsMode: String
    let vulkanFeatureEnabled: Bool
    let emulatorArguments: [String]
    let emulatorEnvironment: [String: String]
}

struct GuestVulkanSnapshot: Codable, Equatable, Sendable {
    let adbSerial: String
    let adbConnected: Bool
    let roHardwareVulkan: String?
    let vulkanComputeFeature: Bool
    let vulkanVersionRaw: String?
    let vulkanLevel: String?
    let guestAwaiPackages: [String]
}

struct GuestGPUProbeReport: Codable, Equatable, Sendable {
    static let schemaVersion = "awai-vm-guest-gpu/v1"
    static let architectureValue = "in-vm-vulkan-compute"
    static let inVMInferenceModeValue = "in-vm-ollama-ggml-vulkan"

    let schema: String
    let architecture: String
    let hostOllamaBridgeRemoved: Bool
    let inVMInferenceMode: String
    let hostGpuCapability: HostGPUCapability
    let emulatorVulkan: EmulatorVulkanSupport
    let launchConfiguration: GuestVulkanLaunchConfiguration
    let guestVulkan: GuestVulkanSnapshot?
}

enum GuestGPU {
    static let vulkanICDEnvKey = "ANDROID_EMU_VK_SELECT_ICD"

    static let knownAwaiPackages: [String] = [
        "network.awai.home",
        "network.awai.store",
        "network.awai.itonami",
        "network.itonami.app",
        "network.awai.murakumo",
        "network.awai.hozon",
        "network.awai.drive",
        "network.awai.yotei",
        "network.awai.gaka",
        "network.itonami.dougaka",
        "network.itonami.syachi",
    ]

    static func validateADBSerial(_ serial: String) throws -> String {
        let trimmed = serial.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.hasPrefix("-"),
              trimmed.range(of: #"^[A-Za-z0-9._:-]+$"#, options: .regularExpression) != nil else {
            throw GuestGPUError.invalidADBSerial(serial)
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

    static func emulatorVulkanDirectory(sdkRoot: URL = Instance.sdk) -> URL {
        sdkRoot.appendingPathComponent("emulator/lib64/vulkan", isDirectory: true)
    }

    static func inspectEmulatorVulkan(
        requestedICD: VulkanICD = VulkanICD.defaultICD,
        sdkRoot: URL = Instance.sdk
    ) -> EmulatorVulkanSupport {
        let files = FileManager.default
        let vkDir = emulatorVulkanDirectory(sdkRoot: sdkRoot)
        let loaderPath = vkDir.appendingPathComponent("libvulkan.dylib").path
        let moltenICDPath = vkDir.appendingPathComponent("MoltenVK_icd.json").path
        let moltenLibPath = vkDir.appendingPathComponent("libMoltenVK.dylib").path
        let krispICDPath = vkDir.appendingPathComponent("libkosmickrisp_icd.json").path
        let krispLibPath = vkDir.appendingPathComponent("libvulkan_kosmickrisp.dylib").path

        let loaderAvailable = files.fileExists(atPath: loaderPath)
        let moltenAvailable = files.fileExists(atPath: moltenICDPath) && files.fileExists(atPath: moltenLibPath)
        let krispAvailable = files.fileExists(atPath: krispICDPath) && files.fileExists(atPath: krispLibPath)

        let effectiveICD: VulkanICD
        let fallbackApplied: Bool
        switch requestedICD {
        case .moltenvk:
            if moltenAvailable {
                effectiveICD = .moltenvk
                fallbackApplied = false
            } else if krispAvailable {
                effectiveICD = .kosmickrisp
                fallbackApplied = true
            } else {
                effectiveICD = .automatic
                fallbackApplied = true
            }
        case .kosmickrisp:
            if krispAvailable {
                effectiveICD = .kosmickrisp
                fallbackApplied = false
            } else if moltenAvailable {
                effectiveICD = .moltenvk
                fallbackApplied = true
            } else {
                effectiveICD = .automatic
                fallbackApplied = true
            }
        case .automatic:
            effectiveICD = .automatic
            fallbackApplied = false
        }

        let envValue: String? = (effectiveICD == .automatic) ? nil : effectiveICD.rawValue
        return EmulatorVulkanSupport(
            vulkanDirectoryPath: vkDir.path,
            vulkanLoaderAvailable: loaderAvailable,
            moltenVKAvailable: moltenAvailable,
            kosmicKrispAvailable: krispAvailable,
            requestedICD: requestedICD.rawValue,
            effectiveICD: effectiveICD.rawValue,
            fallbackApplied: fallbackApplied,
            icdEnvironmentValue: envValue
        )
    }

    static func probe(
        graphics: Graphics = Graphics.defaultMode,
        requestedICD: VulkanICD = VulkanICD.defaultICD,
        serial: String? = nil,
        sdkRoot: URL = Instance.sdk
    ) throws -> GuestGPUProbeReport {
        let hostGPU = detectHostGPU()
        let emuVulkan = inspectEmulatorVulkan(requestedICD: requestedICD, sdkRoot: sdkRoot)
        let args = Instance.emulatorArguments(
            avdName: "<avd>",
            gpu: graphics,
            port: nil,
            headless: false
        )
        var envOverrides: [String: String] = [:]
        if graphics == .host, let icdValue = emuVulkan.icdEnvironmentValue {
            envOverrides[vulkanICDEnvKey] = icdValue
        }
        let launchConfig = GuestVulkanLaunchConfiguration(
            graphicsMode: graphics.rawValue,
            vulkanFeatureEnabled: graphics == .host,
            emulatorArguments: args,
            emulatorEnvironment: envOverrides
        )

        var guestSnapshot: GuestVulkanSnapshot?
        if let serial {
            let validSerial = try validateADBSerial(serial)
            guestSnapshot = try probeGuestVulkan(serial: validSerial)
        }

        return GuestGPUProbeReport(
            schema: GuestGPUProbeReport.schemaVersion,
            architecture: GuestGPUProbeReport.architectureValue,
            hostOllamaBridgeRemoved: true,
            inVMInferenceMode: GuestGPUProbeReport.inVMInferenceModeValue,
            hostGpuCapability: hostGPU,
            emulatorVulkan: emuVulkan,
            launchConfiguration: launchConfig,
            guestVulkan: guestSnapshot
        )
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
        throw GuestGPUError.adbUnavailable
    }

    private struct CommandOutput {
        let exitCode: Int32
        let stdout: String
        let stderr: String
    }

    private static func runADB(executable: URL, arguments: [String]) throws -> CommandOutput {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe

        try process.run()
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

    static func probeGuestVulkan(serial: String) throws -> GuestVulkanSnapshot {
        let validSerial = try validateADBSerial(serial)
        let adb = try resolveADBExecutable()

        let stateOut = try runADB(executable: adb, arguments: ["-s", validSerial, "get-state"])
        guard stateOut.exitCode == 0,
              stateOut.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "device" else {
            return GuestVulkanSnapshot(
                adbSerial: validSerial,
                adbConnected: false,
                roHardwareVulkan: nil,
                vulkanComputeFeature: false,
                vulkanVersionRaw: nil,
                vulkanLevel: nil,
                guestAwaiPackages: []
            )
        }

        let propOut = try? runADB(executable: adb, arguments: ["-s", validSerial, "shell", "getprop", "ro.hardware.vulkan"])
        let roVulkanRaw = propOut?.stdout.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let roVulkan = roVulkanRaw.isEmpty ? nil : roVulkanRaw

        let featOut = try? runADB(executable: adb, arguments: ["-s", validSerial, "shell", "cmd", "package", "list", "features"])
        var computeFeature = false
        var versionRaw: String?
        var levelRaw: String?
        if let featText = featOut?.stdout {
            for rawLine in featText.split(whereSeparator: \.isNewline) {
                let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                if line == "feature:android.hardware.vulkan.compute" || line.hasPrefix("feature:android.hardware.vulkan.compute=") {
                    computeFeature = true
                } else if line.hasPrefix("feature:android.hardware.vulkan.version=") {
                    versionRaw = String(line.dropFirst("feature:android.hardware.vulkan.version=".count))
                } else if line.hasPrefix("feature:android.hardware.vulkan.level=") {
                    levelRaw = String(line.dropFirst("feature:android.hardware.vulkan.level=".count))
                }
            }
        }

        let packages = listGuestAwaiPackages(serial: validSerial)
        return GuestVulkanSnapshot(
            adbSerial: validSerial,
            adbConnected: true,
            roHardwareVulkan: roVulkan,
            vulkanComputeFeature: computeFeature,
            vulkanVersionRaw: versionRaw,
            vulkanLevel: levelRaw,
            guestAwaiPackages: packages
        )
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
}
