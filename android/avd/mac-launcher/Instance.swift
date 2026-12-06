import Darwin
import Foundation

enum Graphics: String, CaseIterable {
    case host = "host"
    case automatic = "auto"
    case software = "swiftshader_indirect"

    static let defaultMode: Graphics = .host

    var title: String {
        switch self {
        case .host: "ホスト GPU（推奨・Vulkan / Metal）"
        case .automatic: "自動選択"
        case .software: "ソフトウェア描画"
        }
    }
}

struct LaunchError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct Instance {
    let image: URL
    let storage: URL
    let cpu: Int
    let ramMiB: Int
    let diskGiB: Int
    let gpu: Graphics
    var vulkanICD: VulkanICD = VulkanICD.defaultICD
    var fixture = false

    static let sdk = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Android/sdk", isDirectory: true)
    static let maxCPU = min(8, ProcessInfo.processInfo.activeProcessorCount)
    static let maxRAM = min(8192, Int(ProcessInfo.processInfo.physicalMemory / 2 / 1_048_576))

    private struct Identity: Codable, Equatable {
        let name: String
        let image: String
        let diskGiB: Int
        let fixture: Bool
    }

    // The API 37 SDK image reports a minor API level ("37.0"); the matching SDK
    // platform directory and AVD target are then named "android-37.0".
    static func validateImage(at image: URL, fixture: Bool = false) throws -> (api: String, tag: String) {
        let source = try String(contentsOf: image.appendingPathComponent("source.properties"), encoding: .utf8)
        let rows = source.split(whereSeparator: \.isNewline).map { $0.split(separator: "=", maxSplits: 1) }
        func value(_ key: String) -> String? {
            rows.first { $0.count == 2 && $0[0].trimmingCharacters(in: .whitespaces) == key }?
                .last?.trimmingCharacters(in: .whitespaces)
        }
        guard let tag = value("SystemImage.TagId"),
              tag == (fixture ? "default" : "awai"),
              value("SystemImage.Abi") == "arm64-v8a",
              let api = value("AndroidVersion.ApiLevel"),
              api.range(of: #"^[0-9]+(\.[0-9]+)?$"#, options: .regularExpression) != nil else {
            throw LaunchError(fixture ? "ARM64 SDK の default イメージを指定してください。" :
                "Awai OS の展開済み ARM64 イメージを指定してください。")
        }
        for file in ["system.img", "vendor.img", "ramdisk.img", "kernel-ranchu"] {
            let info = try image.appendingPathComponent(file).resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true, (info.fileSize ?? 0) > 0 else {
                throw LaunchError("イメージに有効な \(file) がありません。")
            }
        }
        return (api, tag)
    }

    private func metadata() throws -> (api: String, tag: String) {
        try Self.validateImage(at: image, fixture: fixture)
    }

    func start(port: Int? = nil, headless: Bool = false) throws -> RunningInstance {
        #if !arch(arm64)
        throw LaunchError("Apple Silicon ネイティブで起動してください。")
        #endif
        let files = FileManager.default
        let emulator = Self.sdk.appendingPathComponent("emulator/emulator")
        guard files.isExecutableFile(atPath: emulator.path) else {
            throw LaunchError("Android Emulator が ~/Library/Android/sdk にありません。")
        }
        guard (2...max(2, Self.maxCPU)).contains(cpu), (2048...max(2048, Self.maxRAM)).contains(ramMiB),
              (6...256).contains(diskGiB) else {
            throw LaunchError("vCPU・メモリ・データ容量を選択範囲内で指定してください。")
        }
        guard [image.path, storage.path].allSatisfy({ !$0.contains("\n") && !$0.contains("\r") }),
              try storage.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
            throw LaunchError("使用できる保存先フォルダを選んでください。")
        }
        _ = try DriveStorage.validatePath(storage, requireExistingDirectory: true)
        let (api, tag) = try metadata()
        let folder = storage.appendingPathComponent(fixture ? "Awai SDK QA.vm" : "Awai OS.vm", isDirectory: true)
        let identityFile = folder.appendingPathComponent("instance.json")
        if !files.fileExists(atPath: identityFile.path) {
            let available = try storage.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
            guard let available, Int64(available) >= Int64(diskGiB) * 1_073_741_824 else {
                throw LaunchError("選択した Android データ容量に対して保存先の空きが不足しています。")
            }
        }
        if !files.fileExists(atPath: folder.path) {
            do {
                try files.createDirectory(at: folder, withIntermediateDirectories: false,
                                          attributes: [.posixPermissions: 0o700])
            } catch CocoaError.fileWriteFileExists {
                // Another launch created it. The instance lock below arbitrates ownership.
            }
        }

        let lock = Darwin.open(folder.appendingPathComponent("instance.lock").path,
                               O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard lock >= 0 else { throw LaunchError("VM の保存先をロックできません。") }
        var ownsLock = true
        defer { if ownsLock { Darwin.close(lock) } }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
            throw LaunchError("この VM はすでに起動中です。")
        }

        let identity: Identity
        if files.fileExists(atPath: identityFile.path) {
            identity = try JSONDecoder().decode(Identity.self, from: Data(contentsOf: identityFile))
            guard identity.image == image.path, identity.diskGiB == diskGiB, identity.fixture == fixture else {
                throw LaunchError("既存 VM のイメージとデータ容量を指定してください。新しい VM は別のフォルダに作成できます。")
            }
        } else {
            let existingEntries = Set(try files.contentsOfDirectory(atPath: folder.path))
            let allowedInitialEntries: Set<String> = ["instance.lock", DriveStorage.metadataFileName]
            guard existingEntries.contains("instance.lock"), existingEntries.isSubset(of: allowedInitialEntries) else {
                throw LaunchError("保存先に未確認の VM データがあります。別のフォルダを選んでください。")
            }
            identity = Identity(name: "Awai_" + UUID().uuidString.replacingOccurrences(of: "-", with: ""),
                                image: image.path, diskGiB: diskGiB, fixture: fixture)
            try JSONEncoder().encode(identity).write(to: identityFile, options: .atomic)
        }

        _ = try DriveStorage.prepareAndVerify(storageRoot: storage, fixture: fixture, createIfMissing: true)

        let avd = folder.appendingPathComponent("\(identity.name).avd", isDirectory: true)
        try files.createDirectory(at: avd, withIntermediateDirectories: true)
        let backing = """
        avd.ini.encoding=UTF-8
        abi.type=arm64-v8a
        hw.cpu.arch=arm64
        hw.cpu.ncore=\(cpu)
        hw.ramSize=\(ramMiB)
        hw.lcd.width=1440
        hw.lcd.height=900
        hw.lcd.density=160
        hw.keyboard=yes
        hw.mainKeys=no
        hw.gpu.enabled=yes
        disk.dataPartition.size=\(Int64(diskGiB) * 1_073_741_824)
        image.sysdir.1=\(image.path)/
        tag.id=\(tag)
        PlayStore.enabled=false

        """
        try backing.write(to: avd.appendingPathComponent("config.ini"), atomically: true, encoding: .utf8)
        try "avd.ini.encoding=UTF-8\npath=\(avd.path)\ntarget=android-\(api)\n".write(
            to: folder.appendingPathComponent("\(identity.name).ini"), atomically: true, encoding: .utf8)

        let logURL = folder.appendingPathComponent("emulator.log")
        if !files.fileExists(atPath: logURL.path) { try Data().write(to: logURL) }
        let log = try FileHandle(forWritingTo: logURL)
        try log.seekToEnd()
        let effectivePort = port ?? Self.findAvailableEmulatorPort()
        let process = Process()
        process.executableURL = emulator
        process.environment = Self.emulatorEnvironment(
            folder: folder,
            gpu: gpu,
            vulkanICD: vulkanICD,
            baseEnvironment: ProcessInfo.processInfo.environment
        )
        process.arguments = Self.emulatorArguments(
            avdName: identity.name,
            gpu: gpu,
            port: effectivePort,
            headless: headless
        )
        process.standardOutput = log
        process.standardError = log
        process.terminationHandler = { _ in Darwin.close(lock) }
        try process.run()
        ownsLock = false
        return RunningInstance(process: process, logURL: logURL, port: effectivePort)
    }

    static func emulatorArguments(
        avdName: String,
        gpu: Graphics,
        port: Int?,
        headless: Bool
    ) -> [String] {
        var args = ["-avd", avdName, "-no-snapshot", "-no-audio", "-accel", "on", "-gpu", gpu.rawValue]
        if gpu == .host {
            args.append(contentsOf: ["-feature", "Vulkan"])
        }
        if let port {
            args.append(contentsOf: ["-port", String(port)])
        }
        if headless {
            args.append(contentsOf: ["-no-window", "-show-kernel"])
        }
        return args
    }

    static func emulatorEnvironment(
        folder: URL,
        gpu: Graphics,
        vulkanICD: VulkanICD,
        baseEnvironment: [String: String],
        sdkRoot: URL = Instance.sdk
    ) -> [String: String] {
        var env = baseEnvironment.merging(
            ["ANDROID_AVD_HOME": folder.path, "ANDROID_HOME": sdkRoot.path]
        ) { _, new in new }
        if gpu == .host {
            let support = GuestGPU.inspectEmulatorVulkan(requestedICD: vulkanICD, sdkRoot: sdkRoot)
            if let icdValue = support.icdEnvironmentValue {
                env[GuestGPU.vulkanICDEnvKey] = icdValue
            } else {
                env.removeValue(forKey: GuestGPU.vulkanICDEnvKey)
            }
        } else {
            env.removeValue(forKey: GuestGPU.vulkanICDEnvKey)
        }
        return env
    }

    static func findAvailableEmulatorPort() -> Int? {
        for candidate in stride(from: 5554, through: 5584, by: 2) {
            if isLoopbackPortFree(UInt16(candidate)) && isLoopbackPortFree(UInt16(candidate + 1)) {
                return candidate
            }
        }
        return nil
    }

    private static func isLoopbackPortFree(_ port: UInt16) -> Bool {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let result = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return result == 0
    }
}

struct RunningInstance {
    let process: Process
    let logURL: URL
    let port: Int?

    var adbSerial: String {
        "emulator-\(port ?? 5554)"
    }
}
