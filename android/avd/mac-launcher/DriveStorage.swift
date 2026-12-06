import Darwin
import Foundation

enum DriveStorageError: LocalizedError {
    case invalidPath(String)
    case prohibitedDiskImageContainer(String)
    case nonAPFSVolume(filesystem: String, mountPoint: String)
    case notADirectory(String)
    case metadataVerificationFailed(String)

    var errorDescription: String? {
        switch self {
        case let .invalidPath(detail):
            return "Awai Drive ストレージパスが不正です: \(detail)"
        case let .prohibitedDiskImageContainer(component):
            return "ディスクイメージ（\(component)）内のパスは Awai VM / Awai Drive ライブストレージに使用できません。APFS ボリューム上の通常フォルダを指定してください。"
        case let .nonAPFSVolume(filesystem, mountPoint):
            return "非 APFS ボリューム（\(filesystem)、マウント先: \(mountPoint)）は Awai VM / Awai Drive ライブストレージに使用できません。APFS フォーマットのボリュームを指定してください。"
        case let .notADirectory(path):
            return "指定されたパスはフォルダではありません: \(path)"
        case let .metadataVerificationFailed(detail):
            return "drive-storage.json の検証に失敗しました: \(detail)"
        }
    }
}

struct DriveVolumeInfo: Codable, Equatable, Sendable {
    let filesystem: String
    let mountPoint: String
    let volumeName: String
    let isExternalVolume: Bool
    let caseSensitive: Bool
    let freeGiB: Double
    let totalGiB: Double?
}

struct ExternalDriveCandidate: Equatable, Sendable {
    let volumeName: String
    let volumePath: String
    let recommendedStoragePath: String
    let filesystem: String
    let caseSensitive: Bool
    let freeGiB: Double
}

struct DriveStorageMetadata: Codable, Equatable, Sendable {
    static let schemaVersion = "awai-vm-drive-storage/v1"
    static let guestSyncModeValue = "e2ee-yataverse-local-cache"
    static let modelsCacheRelativePathValue = "Awai Drive/models"
    static let fileName = "drive-storage.json"

    let schema: String
    let storageRoot: String
    let vmFolder: String
    let modelsCacheDir: String
    let modelsCacheRelativePath: String
    let guestSyncMode: String
    let volumeFilesystem: String
    let volumeMountPoint: String
    let isExternalVolume: Bool
    let caseSensitive: Bool
    let freeGiB: Double
    let sparsebundleProhibited: Bool
    let updatedAt: String
}

struct DriveStorageValidationReport: Codable, Equatable, Sendable {
    let schema: String
    let valid: Bool
    let storageRoot: String
    let volume: DriveVolumeInfo
    let sparsebundleProhibited: Bool
    let driveStorageMetadataPath: String
    let driveStorageMetadataReady: Bool
    let metadata: DriveStorageMetadata?
}

enum DriveStorage {
    static let metadataFileName = DriveStorageMetadata.fileName
    static let preferredExternalVolumePath = "/Volumes/261201"
    static let preferredExternalStoragePath = "/Volumes/261201/archive/awai-drive-vm"
    private static let prohibitedExtensions = [".sparsebundle", ".sparseimage", ".dmg"]

    static func vmFolder(storageRoot: URL, fixture: Bool = false) -> URL {
        storageRoot.appendingPathComponent(fixture ? "Awai SDK QA.vm" : "Awai OS.vm", isDirectory: true)
    }

    static func metadataURL(storageRoot: URL, fixture: Bool = false) -> URL {
        vmFolder(storageRoot: storageRoot, fixture: fixture)
            .appendingPathComponent(metadataFileName, isDirectory: false)
    }

    static func modelsCacheURL(storageRoot: URL) -> URL {
        storageRoot
            .appendingPathComponent("Awai Drive", isDirectory: true)
            .appendingPathComponent("models", isDirectory: true)
    }

    static func validatePath(_ rawURL: URL, requireExistingDirectory: Bool = false) throws -> (resolvedURL: URL, volume: DriveVolumeInfo) {
        let rawPath = rawURL.path
        guard !rawPath.isEmpty,
              !rawPath.contains("\n"),
              !rawPath.contains("\r"),
              !rawPath.contains("\0") else {
            throw DriveStorageError.invalidPath("空または制御文字を含むパスは指定できません。")
        }

        try rejectProhibitedContainerComponents(in: rawURL)
        let resolvedURL = rawURL.resolvingSymlinksInPath().standardizedFileURL
        try rejectProhibitedContainerComponents(in: resolvedURL)

        let files = FileManager.default
        var isDir: ObjCBool = false
        if files.fileExists(atPath: resolvedURL.path, isDirectory: &isDir) {
            guard isDir.boolValue else {
                throw DriveStorageError.notADirectory(resolvedURL.path)
            }
        } else if requireExistingDirectory {
            throw DriveStorageError.invalidPath("指定されたフォルダが存在しません: \(resolvedURL.path)")
        }

        let ancestor = nearestExistingAncestor(for: resolvedURL)
        let volume = try inspectVolume(at: ancestor)

        try rejectProhibitedContainerComponents(in: URL(fileURLWithPath: volume.mountPoint, isDirectory: true))

        guard volume.filesystem.lowercased() == "apfs" else {
            throw DriveStorageError.nonAPFSVolume(filesystem: volume.filesystem, mountPoint: volume.mountPoint)
        }

        // Preserve top-level directory layout on /Volumes/261201 (worktrees/ and archive/ only).
        if resolvedURL.path == preferredExternalVolumePath {
            throw DriveStorageError.invalidPath(
                "/Volumes/261201 直下は使用できません。/Volumes/261201/archive/awai-drive-vm を指定してください。"
            )
        }
        if resolvedURL.path.hasPrefix(preferredExternalVolumePath + "/") {
            let suffix = String(resolvedURL.path.dropFirst((preferredExternalVolumePath + "/").count))
            let topLevel = suffix.split(separator: "/", maxSplits: 1).first.map(String.init) ?? ""
            if topLevel != "archive" && topLevel != "worktrees" {
                throw DriveStorageError.invalidPath(
                    "/Volumes/261201 直下に新しいディレクトリは作成できません。archive/ 配下（例: \(preferredExternalStoragePath)）を指定してください。"
                )
            }
        }

        return (resolvedURL, volume)
    }

    private static func rejectProhibitedContainerComponents(in url: URL) throws {
        for component in url.pathComponents {
            let lowered = component.lowercased()
            for ext in prohibitedExtensions where lowered.hasSuffix(ext) {
                throw DriveStorageError.prohibitedDiskImageContainer(component)
            }
        }
    }

    private static func nearestExistingAncestor(for url: URL) -> URL {
        let files = FileManager.default
        var current = url
        while !files.fileExists(atPath: current.path) {
            let parent = current.deletingLastPathComponent()
            if parent.path == current.path {
                break
            }
            current = parent
        }
        return current
    }

    static func inspectVolume(at existingURL: URL) throws -> DriveVolumeInfo {
        var fs = Darwin.statfs()
        let rc: Int32 = statfs(existingURL.path, &fs)
        guard rc == 0 else {
            let err = String(cString: strerror(errno))
            throw DriveStorageError.invalidPath("ボリューム情報を取得できません（\(err)）。")
        }

        let filesystem = withUnsafePointer(to: &fs.f_fstypename) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: Int(MFSTYPENAMELEN)) {
                String(cString: $0)
            }
        }
        let mountPoint = withUnsafePointer(to: &fs.f_mntonname) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) {
                String(cString: $0)
            }
        }

        let resourceKeys: Set<URLResourceKey> = [
            .volumeNameKey,
            .volumeIsInternalKey,
            .volumeIsRemovableKey,
            .volumeSupportsCaseSensitiveNamesKey,
            .volumeAvailableCapacityKey,
            .volumeTotalCapacityKey,
        ]
        let values = try? existingURL.resourceValues(forKeys: resourceKeys)

        let freeBytes: Int64
        if let available = values?.volumeAvailableCapacity {
            freeBytes = Int64(available)
        } else {
            freeBytes = Int64(fs.f_bavail) * Int64(fs.f_bsize)
        }
        let freeGiB = (Double(freeBytes) / 1_073_741_824.0 * 100).rounded() / 100

        let totalGiB: Double?
        if let total = values?.volumeTotalCapacity {
            totalGiB = (Double(total) / 1_073_741_824.0 * 100).rounded() / 100
        } else {
            totalGiB = nil
        }

        let isInternal = values?.volumeIsInternal ?? (mountPoint == "/" || mountPoint.hasPrefix("/System/Volumes/"))
        let isExternal = !isInternal || mountPoint.hasPrefix("/Volumes/")
        let caseSensitive = values?.volumeSupportsCaseSensitiveNames ?? false
        let volumeName = values?.volumeName ?? URL(fileURLWithPath: mountPoint).lastPathComponent

        return DriveVolumeInfo(
            filesystem: filesystem.lowercased(),
            mountPoint: mountPoint,
            volumeName: volumeName,
            isExternalVolume: isExternal,
            caseSensitive: caseSensitive,
            freeGiB: freeGiB,
            totalGiB: totalGiB
        )
    }

    static func prepareAndVerify(
        storageRoot rawURL: URL,
        fixture: Bool = false,
        createIfMissing: Bool = true,
        requireExistingRoot: Bool = false
    ) throws -> DriveStorageValidationReport {
        let (resolvedURL, volume) = try validatePath(
            rawURL,
            requireExistingDirectory: requireExistingRoot || !createIfMissing
        )
        let files = FileManager.default
        let folder = vmFolder(storageRoot: resolvedURL, fixture: fixture)
        let modelsDir = modelsCacheURL(storageRoot: resolvedURL)
        let metaURL = metadataURL(storageRoot: resolvedURL, fixture: fixture)

        if createIfMissing {
            if !files.fileExists(atPath: resolvedURL.path) {
                try files.createDirectory(at: resolvedURL, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            }
            if !files.fileExists(atPath: folder.path) {
                try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            }
            if !files.fileExists(atPath: modelsDir.path) {
                try files.createDirectory(at: modelsDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            }

            let formatter = ISO8601DateFormatter()
            let metadata = DriveStorageMetadata(
                schema: DriveStorageMetadata.schemaVersion,
                storageRoot: resolvedURL.path,
                vmFolder: folder.path,
                modelsCacheDir: modelsDir.path,
                modelsCacheRelativePath: DriveStorageMetadata.modelsCacheRelativePathValue,
                guestSyncMode: DriveStorageMetadata.guestSyncModeValue,
                volumeFilesystem: volume.filesystem,
                volumeMountPoint: volume.mountPoint,
                isExternalVolume: volume.isExternalVolume,
                caseSensitive: volume.caseSensitive,
                freeGiB: volume.freeGiB,
                sparsebundleProhibited: true,
                updatedAt: formatter.string(from: Date())
            )

            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            var encoded = try encoder.encode(metadata)
            encoded.append(0x0A)
            try encoded.write(to: metaURL, options: .atomic)
        }

        let verified = try readAndVerifyMetadata(at: metaURL, expectedStorageRoot: resolvedURL.path)
        return DriveStorageValidationReport(
            schema: DriveStorageMetadata.schemaVersion,
            valid: true,
            storageRoot: resolvedURL.path,
            volume: volume,
            sparsebundleProhibited: true,
            driveStorageMetadataPath: metaURL.path,
            driveStorageMetadataReady: verified != nil,
            metadata: verified
        )
    }

    static func readAndVerifyMetadata(at metaURL: URL, expectedStorageRoot: String? = nil) throws -> DriveStorageMetadata? {
        guard FileManager.default.fileExists(atPath: metaURL.path) else {
            return nil
        }
        let data = try Data(contentsOf: metaURL)
        let decoded = try JSONDecoder().decode(DriveStorageMetadata.self, from: data)
        guard decoded.schema == DriveStorageMetadata.schemaVersion else {
            throw DriveStorageError.metadataVerificationFailed("不正なスキーマ: \(decoded.schema)")
        }
        guard decoded.sparsebundleProhibited else {
            throw DriveStorageError.metadataVerificationFailed("sparsebundleProhibited が true ではありません。")
        }
        guard decoded.volumeFilesystem.lowercased() == "apfs" else {
            throw DriveStorageError.metadataVerificationFailed("volumeFilesystem が apfs ではありません。")
        }
        guard decoded.guestSyncMode == DriveStorageMetadata.guestSyncModeValue else {
            throw DriveStorageError.metadataVerificationFailed("guestSyncMode が不正です: \(decoded.guestSyncMode)")
        }
        guard decoded.modelsCacheRelativePath == DriveStorageMetadata.modelsCacheRelativePathValue else {
            throw DriveStorageError.metadataVerificationFailed("modelsCacheRelativePath が不正です。")
        }
        if let expectedStorageRoot, decoded.storageRoot != expectedStorageRoot {
            throw DriveStorageError.metadataVerificationFailed("storageRoot が一致しません。")
        }
        return decoded
    }

    static func inspectReadOnly(storageRoot rawURL: URL, fixture: Bool = false) -> Result<DriveStorageValidationReport, Error> {
        do {
            let (resolvedURL, volume) = try validatePath(rawURL, requireExistingDirectory: false)
            let metaURL = metadataURL(storageRoot: resolvedURL, fixture: fixture)
            let existing = try? readAndVerifyMetadata(at: metaURL, expectedStorageRoot: resolvedURL.path)
            return .success(
                DriveStorageValidationReport(
                    schema: DriveStorageMetadata.schemaVersion,
                    valid: true,
                    storageRoot: resolvedURL.path,
                    volume: volume,
                    sparsebundleProhibited: true,
                    driveStorageMetadataPath: metaURL.path,
                    driveStorageMetadataReady: existing != nil,
                    metadata: existing
                )
            )
        } catch {
            return .failure(error)
        }
    }

    static func detectExternalCandidate() -> ExternalDriveCandidate? {
        let preferredVolume = URL(fileURLWithPath: preferredExternalVolumePath, isDirectory: true)
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: preferredVolume.path, isDirectory: &isDir),
           isDir.boolValue,
           let volume = try? inspectVolume(at: preferredVolume),
           volume.filesystem.lowercased() == "apfs",
           (try? validatePath(URL(fileURLWithPath: preferredExternalStoragePath, isDirectory: true))) != nil {
            return ExternalDriveCandidate(
                volumeName: volume.volumeName,
                volumePath: preferredVolume.path,
                recommendedStoragePath: preferredExternalStoragePath,
                filesystem: volume.filesystem,
                caseSensitive: volume.caseSensitive,
                freeGiB: volume.freeGiB
            )
        }
        return nil
    }
}
