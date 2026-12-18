import CryptoKit
import Darwin
import Foundation

enum DigestSource: String, Codable, Sendable {
    case manual
    case manifest
    case siblingSHA256SUMS = "sibling_sha256sums"
    case none
}

struct VMBuildEntry: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let version: String
    let buildId: String?
    let datetime: Int64?
    let apiLevel: String
    let tagId: String
    let channel: String?
    let url: String
    let sha256: String
    let size: Int64?
    let notes: String?

    var displayLabel: String {
        var details: [String] = []
        if let buildId, !buildId.isEmpty {
            details.append(buildId)
        } else if version != id {
            details.append(id)
        }
        details.append("API \(apiLevel)")
        if let channel, !channel.isEmpty {
            details.append(channel)
        }
        if let size, size > 0 {
            details.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
        }
        return details.isEmpty ? version : "\(version) (\(details.joined(separator: " / ")))"
    }
}

struct VMBuildCatalog: Codable, Equatable, Sendable {
    let schema: String
    let device: String?
    let abi: String
    let catalogURL: String
    let builds: [VMBuildEntry]
}

struct PreparedImage: Codable, Equatable, Sendable {
    let imagePath: String
    let sourceURL: String
    let resolvedURL: String
    let sha256: String
    let digestVerified: Bool
    let digestSource: DigestSource
    let fromCache: Bool
    let apiLevel: String
    let tagId: String
    let cacheDirectory: String
    let versionId: String?
    let version: String?

    var imageDirectory: URL {
        URL(fileURLWithPath: imagePath, isDirectory: true)
    }
}

struct ImageCacheReceipt: Codable, Equatable, Sendable {
    let schema: String
    let sourceURL: String
    let resolvedURL: String
    let sha256: String
    let digestVerified: Bool
    let digestSource: DigestSource
    let imageRelativePath: String
    let apiLevel: String
    let tagId: String
    let preparedAt: String
    let versionId: String?
    let version: String?
}

enum ImageDownloadProgress: Sendable {
    case resolving
    case checkingCache
    case downloading(receivedBytes: Int64, expectedBytes: Int64?)
    case verifying
    case extracting
    case validating

    var statusText: String {
        switch self {
        case .resolving:
            return "配布情報を確認中…"
        case .checkingCache:
            return "キャッシュを確認中…"
        case let .downloading(received, expected):
            let formattedReceived = ByteCountFormatter.string(fromByteCount: received, countStyle: .file)
            if let expected, expected > 0 {
                let formattedExpected = ByteCountFormatter.string(fromByteCount: expected, countStyle: .file)
                let percent = Int((Double(received) / Double(expected) * 100.0).rounded())
                return "ダウンロード中… \(formattedReceived) / \(formattedExpected)（\(min(100, max(0, percent)))%）"
            }
            return "ダウンロード中… \(formattedReceived)"
        case .verifying:
            return "SHA-256 ダイジェストを検証中…"
        case .extracting:
            return "ZIP アーカイブを安全に展開中…"
        case .validating:
            return "ARM64 イメージを検証中…"
        }
    }

    var fractionCompleted: Double? {
        switch self {
        case let .downloading(received, expected):
            guard let expected, expected > 0 else { return nil }
            return min(1.0, max(0.0, Double(received) / Double(expected)))
        default:
            return nil
        }
    }
}

struct ImageDownloadError: LocalizedError, Sendable {
    let message: String
    let httpStatusCode: Int?
    let isNetworkError: Bool

    init(_ message: String, httpStatusCode: Int? = nil, isNetworkError: Bool = false) {
        self.message = message
        self.httpStatusCode = httpStatusCode
        self.isNetworkError = isNetworkError
    }

    var errorDescription: String? { message }
}

enum ImageDownloader {
    static let cacheReceiptSchema = "awai.vm.image-cache.v1"
    static let vmBuildsCatalogSchema = "awai-vm-arm64-builds/v1"
    static let defaultCatalogURLString = "https://ota.awai.network/v1/vm/arm64/builds.json"
    static let maxManifestBytes: Int64 = 1_048_576
    static let maxZipEntries = 100_000

    static func cacheRoot(storageDirectory: URL?) -> URL {
        if let storageDirectory {
            return storageDirectory.resolvingSymlinksInPath()
                .appendingPathComponent("Awai OS Images", isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Caches/AwaiVM/images", isDirectory: true)
    }

    static func readReceipt(near imageDirectory: URL) -> ImageCacheReceipt? {
        let resolved = imageDirectory.resolvingSymlinksInPath()
        let candidates = [
            resolved.appendingPathComponent("receipt.json"),
            resolved.deletingLastPathComponent().appendingPathComponent("receipt.json"),
            resolved.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("receipt.json"),
        ]
        for candidate in candidates {
            if let data = try? Data(contentsOf: candidate),
               let receipt = try? JSONDecoder().decode(ImageCacheReceipt.self, from: data),
               receipt.schema == cacheReceiptSchema {
                let expectedDir = candidate.deletingLastPathComponent()
                    .appendingPathComponent(receipt.imageRelativePath, isDirectory: true)
                    .resolvingSymlinksInPath()
                if expectedDir.path == resolved.path {
                    return receipt
                }
            }
        }
        return nil
    }

    static func normalizeSHA256(_ raw: String?) throws -> String? {
        guard let raw else { return nil }
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        if trimmed.lowercased().hasPrefix("sha256:") {
            trimmed = String(trimmed.dropFirst("sha256:".count))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let lower = trimmed.lowercased()
        guard lower.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil else {
            throw ImageDownloadError("SHA-256 ダイジェストは 64 文字の 16 進数で指定してください。")
        }
        return lower
    }

    static func validateRemoteURL(_ url: URL, allowInsecureLocalhost: Bool) throws {
        guard let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(), !host.isEmpty else {
            throw ImageDownloadError("有効なダウンロード URL を指定してください。")
        }
        if url.user != nil || url.password != nil {
            throw ImageDownloadError("認証情報を含む URL は使用できません。")
        }
        if scheme == "https" {
            return
        }
        if scheme == "http" {
            let localHosts: Set<String> = ["127.0.0.1", "localhost", "::1", "[::1]"]
            if allowInsecureLocalhost && localHosts.contains(host) {
                return
            }
            throw ImageDownloadError("リモート URL は https:// のみ使用できます。")
        }
        throw ImageDownloadError("未対応の URL スキームです（https:// を指定してください）。")
    }

    private struct ResolvedSpec {
        let sourceURL: URL
        let archiveURL: URL
        let expectedSHA256: String?
        let expectedBytes: Int64?
        let digestSource: DigestSource
        let digestRequired: Bool
        let versionId: String?
        let version: String?
    }

    static func fetchCatalog(
        urlString: String = defaultCatalogURLString,
        allowInsecureLocalhost: Bool = false
    ) async throws -> VMBuildCatalog {
        let trimmedURL = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty, let catalogURL = URL(string: trimmedURL) else {
            throw ImageDownloadError("有効なカタログ URL を指定してください。")
        }
        try validateRemoteURL(catalogURL, allowInsecureLocalhost: allowInsecureLocalhost)
        let fetched = try await fetchSmallDocument(
            from: catalogURL,
            allowInsecureLocalhost: allowInsecureLocalhost
        )
        return try parseBuildsCatalog(
            data: fetched.data,
            catalogURL: fetched.finalURL,
            allowInsecureLocalhost: allowInsecureLocalhost
        )
    }

    static func selectBuild(from catalog: VMBuildCatalog, versionId: String? = nil) throws -> VMBuildEntry {
        guard !catalog.builds.isEmpty else {
            throw ImageDownloadError("カタログに公開済みの ARM64 VM バージョンがありません。")
        }
        if let rawVersionId = versionId?.trimmingCharacters(in: .whitespacesAndNewlines), !rawVersionId.isEmpty {
            guard let matched = catalog.builds.first(where: { $0.id == rawVersionId }) else {
                throw ImageDownloadError("指定されたバージョン ID（\(rawVersionId)）がカタログに見つかりません。")
            }
            return matched
        }
        return catalog.builds[0]
    }

    static func prepareCatalog(
        catalogURLString: String = defaultCatalogURLString,
        versionId: String? = nil,
        expectedSHA256 rawManualSHA256: String? = nil,
        storageDirectory: URL? = nil,
        allowInsecureLocalhost: Bool = false,
        fixture: Bool = false,
        onProgress: (@Sendable (ImageDownloadProgress) -> Void)? = nil
    ) async throws -> PreparedImage {
        try await prepare(
            urlString: catalogURLString,
            expectedSHA256: rawManualSHA256,
            storageDirectory: storageDirectory,
            allowInsecureLocalhost: allowInsecureLocalhost,
            fixture: fixture,
            versionId: versionId,
            forceCatalog: true,
            onProgress: onProgress
        )
    }

    static func prepare(
        urlString: String,
        expectedSHA256 rawManualSHA256: String? = nil,
        storageDirectory: URL? = nil,
        allowInsecureLocalhost: Bool = false,
        fixture: Bool = false,
        versionId: String? = nil,
        forceCatalog: Bool = false,
        onProgress: (@Sendable (ImageDownloadProgress) -> Void)? = nil
    ) async throws -> PreparedImage {
        let trimmedURL = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty, let initialURL = URL(string: trimmedURL) else {
            throw ImageDownloadError("ダウンロード URL を入力してください。")
        }
        try validateRemoteURL(initialURL, allowInsecureLocalhost: allowInsecureLocalhost)
        let manualSHA256 = try normalizeSHA256(rawManualSHA256)
        let normalizedVersionId: String? = {
            guard let versionId else { return nil }
            let trimmed = versionId.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }()

        if let storageDirectory {
            let values = try? storageDirectory.resourceValues(forKeys: [.isDirectoryKey])
            guard values?.isDirectory == true else {
                throw ImageDownloadError("使用できる保存先フォルダを選んでください。")
            }
        }

        let root = cacheRoot(storageDirectory: storageDirectory)
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        let tmpRoot = root.appendingPathComponent(".tmp", isDirectory: true)
        try files.createDirectory(at: tmpRoot, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])

        try Task.checkCancellation()
        onProgress?(.resolving)

        let spec = try await resolveSpec(
            initialURL: initialURL,
            manualSHA256: manualSHA256,
            versionId: normalizedVersionId,
            forceCatalog: forceCatalog,
            allowInsecureLocalhost: allowInsecureLocalhost
        )

        if spec.digestRequired && spec.expectedSHA256 == nil {
            throw ImageDownloadError("マニフェストに有効な SHA-256 ダイジェストがありません。")
        }

        try Task.checkCancellation()
        onProgress?(.checkingCache)

        if let expectedSHA256 = spec.expectedSHA256 {
            let cacheDir = cacheEntryDirectory(root: root, resolvedURL: spec.archiveURL, sha256: expectedSHA256)
            if let cached = try loadValidCache(
                cacheDir: cacheDir,
                sourceURL: spec.sourceURL,
                resolvedURL: spec.archiveURL,
                expectedSHA256: expectedSHA256,
                versionId: spec.versionId,
                version: spec.version,
                fixture: fixture
            ) {
                return cached
            }
        }

        let runID = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        let partFile = tmpRoot.appendingPathComponent("\(runID).part")
        let stagingDir = tmpRoot.appendingPathComponent("extract-\(runID)", isDirectory: true)
        defer {
            try? files.removeItem(at: partFile)
            try? files.removeItem(at: stagingDir)
        }

        let downloaded = try await streamDownload(
            from: spec.archiveURL,
            to: partFile,
            allowInsecureLocalhost: allowInsecureLocalhost,
            onProgress: onProgress
        )

        try Task.checkCancellation()
        onProgress?(.verifying)

        if let expectedBytes = spec.expectedBytes, expectedBytes > 0, downloaded.bytesReceived != expectedBytes {
            throw ImageDownloadError("ダウンロードサイズが期待値と一致しません（期待: \(expectedBytes) バイト、実際: \(downloaded.bytesReceived) バイト）。")
        }

        let digestVerified: Bool
        if let expectedSHA256 = spec.expectedSHA256 {
            guard downloaded.sha256 == expectedSHA256 else {
                throw ImageDownloadError("SHA-256 ダイジェストが一致しません（期待: \(expectedSHA256.prefix(16))…、実際: \(downloaded.sha256.prefix(16))…）。")
            }
            digestVerified = true
        } else {
            digestVerified = false
        }

        try Task.checkCancellation()
        onProgress?(.extracting)

        try files.createDirectory(at: stagingDir, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        try validateZipArchive(at: partFile, destinationRoot: stagingDir)
        try await extractZipArchive(at: partFile, to: stagingDir)
        try auditExtractedTree(root: stagingDir)

        try Task.checkCancellation()
        onProgress?(.validating)

        let (stagedImageDir, relativeImagePath, apiLevel, tagId) = try locateAndValidateImage(
            in: stagingDir,
            fixture: fixture
        )
        _ = stagedImageDir

        let finalCacheDir = cacheEntryDirectory(root: root, resolvedURL: spec.archiveURL, sha256: downloaded.sha256)
        let backupDir = tmpRoot.appendingPathComponent("replaced-\(runID)", isDirectory: true)
        defer { try? files.removeItem(at: backupDir) }

        if files.fileExists(atPath: finalCacheDir.path) {
            try files.moveItem(at: finalCacheDir, to: backupDir)
        }
        do {
            try files.moveItem(at: stagingDir, to: finalCacheDir)
        } catch {
            if files.fileExists(atPath: backupDir.path) && !files.fileExists(atPath: finalCacheDir.path) {
                try? files.moveItem(at: backupDir, to: finalCacheDir)
            }
            throw error
        }

        let resolvedImageDir = finalCacheDir
            .appendingPathComponent(relativeImagePath, isDirectory: true)
            .resolvingSymlinksInPath()
        let receipt = ImageCacheReceipt(
            schema: cacheReceiptSchema,
            sourceURL: spec.sourceURL.absoluteString,
            resolvedURL: spec.archiveURL.absoluteString,
            sha256: downloaded.sha256,
            digestVerified: digestVerified,
            digestSource: spec.digestSource,
            imageRelativePath: relativeImagePath,
            apiLevel: apiLevel,
            tagId: tagId,
            preparedAt: ISO8601DateFormatter().string(from: Date()),
            versionId: spec.versionId,
            version: spec.version
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(receipt).write(
            to: finalCacheDir.appendingPathComponent("receipt.json"),
            options: .atomic
        )

        return PreparedImage(
            imagePath: resolvedImageDir.path,
            sourceURL: spec.sourceURL.absoluteString,
            resolvedURL: spec.archiveURL.absoluteString,
            sha256: downloaded.sha256,
            digestVerified: digestVerified,
            digestSource: spec.digestSource,
            fromCache: false,
            apiLevel: apiLevel,
            tagId: tagId,
            cacheDirectory: finalCacheDir.path,
            versionId: spec.versionId,
            version: spec.version
        )
    }

    // MARK: - Resolution (Manifest / Pointer / Sibling SHA256SUMS)

    private static func cacheEntryDirectory(root: URL, resolvedURL: URL, sha256: String) -> URL {
        let keyMaterial = Data("\(resolvedURL.absoluteString)\n\(sha256)".utf8)
        let keyHash = SHA256.hash(data: keyMaterial).map { String(format: "%02x", $0) }.joined()
        let folderName = "\(keyHash.prefix(24))-\(sha256.prefix(12))"
        return root.appendingPathComponent(folderName, isDirectory: true)
    }

    private static func loadValidCache(
        cacheDir: URL,
        sourceURL: URL,
        resolvedURL: URL,
        expectedSHA256: String,
        versionId: String?,
        version: String?,
        fixture: Bool
    ) throws -> PreparedImage? {
        let receiptURL = cacheDir.appendingPathComponent("receipt.json")
        guard let data = try? Data(contentsOf: receiptURL),
              let receipt = try? JSONDecoder().decode(ImageCacheReceipt.self, from: data),
              receipt.schema == cacheReceiptSchema,
              receipt.digestVerified,
              receipt.resolvedURL == resolvedURL.absoluteString,
              receipt.sha256 == expectedSHA256 else {
            return nil
        }
        let imageDir = cacheDir.appendingPathComponent(receipt.imageRelativePath, isDirectory: true)
            .resolvingSymlinksInPath()
        guard (try? auditExtractedTree(root: imageDir)) != nil,
              let (apiLevel, tagId) = try? Instance.validateImage(at: imageDir, fixture: fixture) else {
            return nil
        }
        return PreparedImage(
            imagePath: imageDir.path,
            sourceURL: sourceURL.absoluteString,
            resolvedURL: resolvedURL.absoluteString,
            sha256: receipt.sha256,
            digestVerified: true,
            digestSource: receipt.digestSource,
            fromCache: true,
            apiLevel: apiLevel,
            tagId: tagId,
            cacheDirectory: cacheDir.path,
            versionId: versionId ?? receipt.versionId,
            version: version ?? receipt.version
        )
    }

    private static func looksLikeJSONManifest(_ url: URL) -> Bool {
        url.pathExtension.lowercased() == "json"
    }

    private static func looksLikeTextManifest(_ url: URL) -> Bool {
        let name = url.lastPathComponent.lowercased()
        let ext = url.pathExtension.lowercased()
        return name == "sha256sums" || name == "sha256sums.txt"
            || ext == "txt" || ext == "sha256" || ext == "sums" || ext == "sha256sums"
    }

    private static func parseStrictInt64(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber else { return nil }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
        let doubleValue = number.doubleValue
        if !doubleValue.isFinite || floor(doubleValue) != doubleValue { return nil }
        return number.int64Value
    }

    private static func parseOptionalString(_ dict: [String: Any], key: String, entryID: String) throws -> String? {
        guard let raw = dict[key], !(raw is NSNull) else { return nil }
        guard let str = raw as? String else {
            throw ImageDownloadError("カタログのエントリ（\(entryID)）の \(key) フィールドが不正です。")
        }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func parseBuildsCatalog(
        data: Data,
        catalogURL: URL,
        allowInsecureLocalhost: Bool
    ) throws -> VMBuildCatalog {
        guard let rawObject = try? JSONSerialization.jsonObject(with: data, options: []),
              let dict = rawObject as? [String: Any] else {
            throw ImageDownloadError("バージョンカタログの JSON を解析できませんでした。")
        }

        guard let schema = dict["schema"] as? String, schema == vmBuildsCatalogSchema else {
            throw ImageDownloadError("未対応のバージョンカタログ形式です（\(vmBuildsCatalogSchema) が必要です）。")
        }

        guard let abi = dict["abi"] as? String, abi == "arm64-v8a" else {
            throw ImageDownloadError("バージョンカタログの ABI が arm64-v8a ではありません。")
        }

        let device: String?
        if let rawDevice = dict["device"], !(rawDevice is NSNull) {
            guard let deviceStr = rawDevice as? String else {
                throw ImageDownloadError("バージョンカタログの device フィールドが不正です。")
            }
            let trimmed = deviceStr.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                throw ImageDownloadError("バージョンカタログの device フィールドが空です。")
            }
            device = trimmed
        } else {
            device = nil
        }

        guard let rawBuilds = dict["builds"] as? [Any] else {
            throw ImageDownloadError("バージョンカタログに builds 配列がありません。")
        }

        var seenIDs = Set<String>()
        var parsedEntries: [(index: Int, entry: VMBuildEntry)] = []
        parsedEntries.reserveCapacity(rawBuilds.count)

        for (index, rawItem) in rawBuilds.enumerated() {
            guard let item = rawItem as? [String: Any] else {
                throw ImageDownloadError("バージョンカタログのビルドエントリ（#\(index + 1)）の形式が不正です。")
            }

            guard let rawID = item["id"] as? String else {
                throw ImageDownloadError("バージョンカタログのビルドエントリ（#\(index + 1)）に id がありません。")
            }
            let id = rawID.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, !id.contains("\n"), !id.contains("\r") else {
                throw ImageDownloadError("バージョンカタログのビルドエントリ（#\(index + 1)）の id が不正です。")
            }
            guard seenIDs.insert(id).inserted else {
                throw ImageDownloadError("バージョンカタログに重複したバージョン ID（\(id)）が含まれています。")
            }

            guard let rawTagId = item["tagId"] as? String, rawTagId == "awai" else {
                throw ImageDownloadError("カタログのエントリ（\(id)）の tagId が不正です（awai が必要です）。")
            }

            guard let rawApiLevel = item["apiLevel"] as? String else {
                throw ImageDownloadError("カタログのエントリ（\(id)）に apiLevel がありません。")
            }
            let apiLevel = rawApiLevel.trimmingCharacters(in: .whitespacesAndNewlines)
            guard apiLevel.range(of: #"^[0-9]+(\.[0-9]+)?$"#, options: .regularExpression) != nil else {
                throw ImageDownloadError("カタログのエントリ（\(id)）の apiLevel（\(apiLevel)）が不正です。")
            }

            guard let rawURL = item["url"] as? String else {
                throw ImageDownloadError("カタログのエントリ（\(id)）に url がありません。")
            }
            let trimmedURL = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedURL.isEmpty,
                  let entryURL = URL(string: trimmedURL),
                  entryURL.scheme != nil,
                  entryURL.host != nil else {
                throw ImageDownloadError("カタログのエントリ（\(id)）のダウンロード URL が不正です。")
            }
            try validateRemoteURL(entryURL, allowInsecureLocalhost: allowInsecureLocalhost)

            guard let rawSHA256 = item["sha256"] as? String else {
                throw ImageDownloadError("カタログのエントリ（\(id)）に sha256 がありません。")
            }
            let trimmedSHA256 = rawSHA256.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmedSHA256.range(of: #"^[0-9a-fA-F]{64}$"#, options: .regularExpression) != nil else {
                throw ImageDownloadError("カタログのエントリ（\(id)）の sha256 が不正です（64 文字の 16 進数が必要です）。")
            }
            let normalizedSHA256 = trimmedSHA256.lowercased()

            let version: String
            if let rawVersion = item["version"], !(rawVersion is NSNull) {
                guard let versionStr = rawVersion as? String else {
                    throw ImageDownloadError("カタログのエントリ（\(id)）の version が不正です。")
                }
                let trimmedVersion = versionStr.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmedVersion.isEmpty else {
                    throw ImageDownloadError("カタログのエントリ（\(id)）の version が空です。")
                }
                version = trimmedVersion
            } else {
                version = id
            }

            let buildId = try parseOptionalString(item, key: "buildId", entryID: id)
            let channel = try parseOptionalString(item, key: "channel", entryID: id)
            let notes = try parseOptionalString(item, key: "notes", entryID: id)

            let datetime: Int64?
            if let rawDatetime = item["datetime"], !(rawDatetime is NSNull) {
                guard let parsedDatetime = parseStrictInt64(rawDatetime), parsedDatetime >= 0 else {
                    throw ImageDownloadError("カタログのエントリ（\(id)）の datetime が不正です。")
                }
                datetime = parsedDatetime
            } else {
                datetime = nil
            }

            let size: Int64?
            if let rawSize = item["size"], !(rawSize is NSNull) {
                guard let parsedSize = parseStrictInt64(rawSize), parsedSize > 0 else {
                    throw ImageDownloadError("カタログのエントリ（\(id)）の size が不正です。")
                }
                size = parsedSize
            } else {
                size = nil
            }

            let entry = VMBuildEntry(
                id: id,
                version: version,
                buildId: buildId,
                datetime: datetime,
                apiLevel: apiLevel,
                tagId: rawTagId,
                channel: channel,
                url: entryURL.absoluteString,
                sha256: normalizedSHA256,
                size: size,
                notes: notes
            )
            parsedEntries.append((index: index, entry: entry))
        }

        let sortedBuilds = parsedEntries.sorted { lhs, rhs in
            switch (lhs.entry.datetime, rhs.entry.datetime) {
            case let (l?, r?) where l != r:
                return l > r
            case (.some, .none):
                return true
            case (.none, .some):
                return false
            default:
                return lhs.index < rhs.index
            }
        }.map(\.entry)

        return VMBuildCatalog(
            schema: schema,
            device: device,
            abi: abi,
            catalogURL: catalogURL.absoluteString,
            builds: sortedBuilds
        )
    }

    private static func resolveSpecFromCatalog(
        data: Data,
        catalogURL: URL,
        sourceURL: URL,
        manualSHA256: String?,
        versionId: String?,
        allowInsecureLocalhost: Bool
    ) throws -> ResolvedSpec {
        let catalog = try parseBuildsCatalog(
            data: data,
            catalogURL: catalogURL,
            allowInsecureLocalhost: allowInsecureLocalhost
        )
        let selected = try selectBuild(from: catalog, versionId: versionId)
        guard let archiveURL = URL(string: selected.url) else {
            throw ImageDownloadError("カタログのエントリ（\(selected.id)）の URL が不正です。")
        }
        try validateRemoteURL(archiveURL, allowInsecureLocalhost: allowInsecureLocalhost)
        let combined = try combineExpectedDigest(
            manualSHA256: manualSHA256,
            resolvedSHA256: selected.sha256,
            resolvedSource: .manifest
        )
        return ResolvedSpec(
            sourceURL: sourceURL,
            archiveURL: archiveURL,
            expectedSHA256: combined.sha256,
            expectedBytes: selected.size,
            digestSource: combined.source,
            digestRequired: true,
            versionId: selected.id,
            version: selected.version
        )
    }

    private static func resolveSpec(
        initialURL: URL,
        manualSHA256: String?,
        versionId: String?,
        forceCatalog: Bool,
        allowInsecureLocalhost: Bool
    ) async throws -> ResolvedSpec {
        if forceCatalog {
            let fetched = try await fetchSmallDocument(from: initialURL, allowInsecureLocalhost: allowInsecureLocalhost)
            return try resolveSpecFromCatalog(
                data: fetched.data,
                catalogURL: fetched.finalURL,
                sourceURL: initialURL,
                manualSHA256: manualSHA256,
                versionId: versionId,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
        }
        if looksLikeJSONManifest(initialURL) {
            let fetched = try await fetchSmallDocument(from: initialURL, allowInsecureLocalhost: allowInsecureLocalhost)
            let parsed = try parseJSONManifest(
                data: fetched.data,
                manifestURL: fetched.finalURL,
                sourceURL: initialURL,
                manualSHA256: manualSHA256,
                versionId: versionId,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
            return try await enrichWithSiblingSHA256IfUnset(
                parsed,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
        }
        if versionId != nil {
            throw ImageDownloadError("--version-id はバージョンカタログ（\(vmBuildsCatalogSchema)）の URL でのみ指定できます。")
        }
        if looksLikeTextManifest(initialURL) {
            let fetched = try await fetchSmallDocument(from: initialURL, allowInsecureLocalhost: allowInsecureLocalhost)
            let parsed = try parseTextManifest(
                data: fetched.data,
                manifestURL: fetched.finalURL,
                sourceURL: initialURL,
                manualSHA256: manualSHA256,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
            return try await enrichWithSiblingSHA256IfUnset(
                parsed,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
        }

        // Direct ZIP URL (or extensionless URL). If manual SHA-256 is already provided,
        // skip sibling network lookup so cache hits require zero network requests.
        if let manualSHA256 {
            return ResolvedSpec(
                sourceURL: initialURL,
                archiveURL: initialURL,
                expectedSHA256: manualSHA256,
                expectedBytes: nil,
                digestSource: .manual,
                digestRequired: true,
                versionId: nil,
                version: nil
            )
        }

        let directSpec = ResolvedSpec(
            sourceURL: initialURL,
            archiveURL: initialURL,
            expectedSHA256: nil,
            expectedBytes: nil,
            digestSource: .none,
            digestRequired: false,
            versionId: nil,
            version: nil
        )
        return try await enrichWithSiblingSHA256IfUnset(
            directSpec,
            allowInsecureLocalhost: allowInsecureLocalhost
        )
    }

    private static func enrichWithSiblingSHA256IfUnset(
        _ spec: ResolvedSpec,
        allowInsecureLocalhost: Bool
    ) async throws -> ResolvedSpec {
        guard spec.expectedSHA256 == nil else { return spec }
        let filename = spec.archiveURL.lastPathComponent
        guard !filename.isEmpty else { return spec }
        let siblingURL = spec.archiveURL.deletingLastPathComponent().appendingPathComponent("SHA256SUMS")
        guard (try? validateRemoteURL(siblingURL, allowInsecureLocalhost: allowInsecureLocalhost)) != nil,
              let siblingDigest = try await fetchSiblingSHA256(
                  from: siblingURL,
                  targetFilename: filename,
                  allowInsecureLocalhost: allowInsecureLocalhost
              ) else {
            return spec
        }
        return ResolvedSpec(
            sourceURL: spec.sourceURL,
            archiveURL: spec.archiveURL,
            expectedSHA256: siblingDigest,
            expectedBytes: spec.expectedBytes,
            digestSource: .siblingSHA256SUMS,
            digestRequired: true,
            versionId: spec.versionId,
            version: spec.version
        )
    }

    private static func combineExpectedDigest(
        manualSHA256: String?,
        resolvedSHA256: String?,
        resolvedSource: DigestSource
    ) throws -> (sha256: String?, source: DigestSource) {
        if let manualSHA256, let resolvedSHA256 {
            guard manualSHA256 == resolvedSHA256 else {
                throw ImageDownloadError("指定された SHA-256 と配布マニフェストの SHA-256 が一致しません。")
            }
            return (manualSHA256, .manual)
        }
        if let manualSHA256 {
            return (manualSHA256, .manual)
        }
        if let resolvedSHA256 {
            return (resolvedSHA256, resolvedSource)
        }
        return (nil, .none)
    }

    private static func parseJSONManifest(
        data: Data,
        manifestURL: URL,
        sourceURL: URL,
        manualSHA256: String?,
        versionId: String?,
        allowInsecureLocalhost: Bool
    ) throws -> ResolvedSpec {
        guard let rawObject = try? JSONSerialization.jsonObject(with: data, options: []) else {
            throw ImageDownloadError("JSON マニフェストを解析できませんでした。")
        }

        // Recognize awai-vm-arm64-builds/v1 multi-version catalogs directly.
        if let rawDict = rawObject as? [String: Any],
           (rawDict["schema"] as? String) == vmBuildsCatalogSchema {
            return try resolveSpecFromCatalog(
                data: data,
                catalogURL: manifestURL,
                sourceURL: sourceURL,
                manualSHA256: manualSHA256,
                versionId: versionId,
                allowInsecureLocalhost: allowInsecureLocalhost
            )
        }

        if versionId != nil {
            throw ImageDownloadError("--version-id はバージョンカタログ（\(vmBuildsCatalogSchema)）の URL でのみ指定できます。")
        }

        // Unwrap signed pointer envelope {"raw": "<json>", "signature": "..."} if present.
        var object: Any = rawObject
        if let dict = rawObject as? [String: Any],
           let rawString = dict["raw"] as? String,
           let rawData = rawString.data(using: .utf8),
           let unwrapped = try? JSONSerialization.jsonObject(with: rawData, options: []) {
            object = unwrapped
        }

        // Unwrap OTA-feed style JSON arrays of offers.
        var entryDict: [String: Any]?
        if let array = object as? [[String: Any]] {
            guard !array.isEmpty else {
                throw ImageDownloadError("マニフェストに利用可能なイメージがありません。")
            }
            entryDict = array.first(where: { offer in
                let arch = (offer["abi"] as? String) ?? (offer["arch"] as? String) ?? ""
                return arch.lowercased().contains("arm64")
            }) ?? array.first
        } else if let dict = object as? [String: Any] {
            entryDict = dict
        }

        guard let dict = entryDict else {
            throw ImageDownloadError("JSON マニフェストの形式が正しくありません。")
        }

        let schema = (dict["schema"] as? String) ?? ""
        var digestRequired = (dict["requireSha256"] as? Bool) == true || schema.hasPrefix("awai.")

        var targetDict = dict
        if let nested = dict["image"] as? [String: Any] {
            targetDict = nested
        } else if let nested = dict["arm64"] as? [String: Any] {
            targetDict = nested
        } else if let nested = dict["avd"] as? [String: Any] {
            targetDict = nested
        }

        var rawURLString: String?
        var rawSHA256String: String?
        var expectedBytes: Int64?

        let urlKeys = ["url", "artifactUrl", "downloadUrl", "archiveUrl"]
        for key in urlKeys {
            if let value = targetDict[key] as? String, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                rawURLString = value.trimmingCharacters(in: .whitespacesAndNewlines)
                break
            }
        }
        if let sha = targetDict["sha256"] as? String {
            rawSHA256String = sha
        } else if targetDict.keys.contains("sha256") {
            throw ImageDownloadError("マニフェストの sha256 フィールドが不正です。")
        }
        if let b = targetDict["bytes"] as? NSNumber {
            expectedBytes = b.int64Value
        } else if let s = targetDict["size"] as? NSNumber {
            expectedBytes = s.int64Value
        }

        // Support Awai release-manifest style `files`: { "<filename>.zip": { "sha256": ..., "bytes": ..., "url"?: ... } }
        if rawURLString == nil, let filesMap = targetDict["files"] as? [String: Any] {
            let zipKeys = filesMap.keys.filter { $0.lowercased().hasSuffix(".zip") }.sorted()
            let chosenName = zipKeys.first(where: { $0 == "awai-arm64-avd.zip" }) ?? zipKeys.first
            if let chosenName, let pin = filesMap[chosenName] as? [String: Any] {
                digestRequired = true
                if let pinURL = (pin["url"] as? String) ?? (pin["artifactUrl"] as? String) {
                    rawURLString = pinURL.trimmingCharacters(in: .whitespacesAndNewlines)
                } else {
                    rawURLString = chosenName
                }
                if let pinSHA = pin["sha256"] as? String {
                    rawSHA256String = pinSHA
                }
                if let pinBytes = (pin["bytes"] as? NSNumber) ?? (pin["size"] as? NSNumber) {
                    expectedBytes = pinBytes.int64Value
                }
            }
        }

        guard let rawURLString,
              let resolvedArchiveURL = URL(string: rawURLString, relativeTo: manifestURL)?.absoluteURL else {
            throw ImageDownloadError("マニフェストに有効なダウンロード URL が含まれていません。")
        }
        try validateRemoteURL(resolvedArchiveURL, allowInsecureLocalhost: allowInsecureLocalhost)

        let manifestSHA256: String?
        if let rawSHA256String {
            // If manifest included a sha256 field, it must be valid 64-hex (never silently ignore malformed value).
            let trimmed = rawSHA256String.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, let normalized = try normalizeSHA256(trimmed) else {
                throw ImageDownloadError("マニフェストの SHA-256 値が不正です。")
            }
            manifestSHA256 = normalized
        } else {
            manifestSHA256 = nil
        }

        if digestRequired && manifestSHA256 == nil && manualSHA256 == nil {
            throw ImageDownloadError("このマニフェスト形式では SHA-256 ダイジェストが必須です。")
        }

        let combined = try combineExpectedDigest(
            manualSHA256: manualSHA256,
            resolvedSHA256: manifestSHA256,
            resolvedSource: .manifest
        )
        return ResolvedSpec(
            sourceURL: sourceURL,
            archiveURL: resolvedArchiveURL,
            expectedSHA256: combined.sha256,
            expectedBytes: expectedBytes,
            digestSource: combined.source,
            digestRequired: digestRequired || combined.sha256 != nil,
            versionId: nil,
            version: nil
        )
    }

    private static func parseTextManifest(
        data: Data,
        manifestURL: URL,
        sourceURL: URL,
        manualSHA256: String?,
        allowInsecureLocalhost: Bool
    ) throws -> ResolvedSpec {
        guard let text = String(data: data, encoding: .utf8) else {
            throw ImageDownloadError("テキストマニフェストを UTF-8 として読み込めませんでした。")
        }

        let lines = text.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("#") }

        // 1. Check SHA256SUMS format: `<64hex>  [*]<filename>`
        let sumsEntries = parseSHA256SUMSLines(lines)
        if !sumsEntries.isEmpty {
            let zipEntries = sumsEntries.filter { $0.filename.lowercased().hasSuffix(".zip") }
            guard let chosen = zipEntries.first(where: {
                URL(fileURLWithPath: $0.filename).lastPathComponent == "awai-arm64-avd.zip"
            }) ?? zipEntries.first else {
                throw ImageDownloadError("SHA256SUMS 内に .zip イメージのエントリが見つかりません。")
            }
            guard let archiveURL = URL(string: chosen.filename, relativeTo: manifestURL)?.absoluteURL else {
                throw ImageDownloadError("SHA256SUMS 内のファイルパスから URL を解決できません。")
            }
            try validateRemoteURL(archiveURL, allowInsecureLocalhost: allowInsecureLocalhost)
            let combined = try combineExpectedDigest(
                manualSHA256: manualSHA256,
                resolvedSHA256: chosen.sha256,
                resolvedSource: .manifest
            )
            return ResolvedSpec(
                sourceURL: sourceURL,
                archiveURL: archiveURL,
                expectedSHA256: combined.sha256,
                expectedBytes: nil,
                digestSource: combined.source,
                digestRequired: true,
                versionId: nil,
                version: nil
            )
        }

        // 2. Key=value or plain URL pointer format
        var foundURL: String?
        var foundSHA256: String?
        for line in lines {
            if let eq = line.firstIndex(of: "=") {
                let key = line[..<eq].trimmingCharacters(in: .whitespaces).lowercased()
                let value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
                if ["url", "artifact_url", "download_url"].contains(key) && foundURL == nil {
                    foundURL = value
                } else if key == "sha256" && foundSHA256 == nil {
                    foundSHA256 = value
                }
            } else if foundURL == nil, (line.hasPrefix("https://") || line.hasPrefix("http://") || line.lowercased().hasSuffix(".zip")) {
                foundURL = line
            } else if foundSHA256 == nil, line.range(of: #"^(sha256:)?[0-9a-fA-F]{64}$"#, options: .regularExpression) != nil {
                foundSHA256 = line
            }
        }

        guard let foundURL,
              let archiveURL = URL(string: foundURL, relativeTo: manifestURL)?.absoluteURL else {
            throw ImageDownloadError("テキストポインタから有効なダウンロード URL を読み取れませんでした。")
        }
        try validateRemoteURL(archiveURL, allowInsecureLocalhost: allowInsecureLocalhost)
        let parsedSHA256 = try normalizeSHA256(foundSHA256)
        let combined = try combineExpectedDigest(
            manualSHA256: manualSHA256,
            resolvedSHA256: parsedSHA256,
            resolvedSource: .manifest
        )
        return ResolvedSpec(
            sourceURL: sourceURL,
            archiveURL: archiveURL,
            expectedSHA256: combined.sha256,
            expectedBytes: nil,
            digestSource: combined.source,
            digestRequired: combined.sha256 != nil,
            versionId: nil,
            version: nil
        )
    }

    private struct SHA256SUMSEntry {
        let sha256: String
        let filename: String
    }

    private static func parseSHA256SUMSLines(_ lines: [String]) -> [SHA256SUMSEntry] {
        var entries: [SHA256SUMSEntry] = []
        let pattern = #"^([0-9a-fA-F]{64})[ \t]+[*]?(.+)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        for line in lines {
            let range = NSRange(line.startIndex..., in: line)
            guard let match = regex.firstMatch(in: line, range: range),
                  let digestRange = Range(match.range(at: 1), in: line),
                  let fileRange = Range(match.range(at: 2), in: line) else {
                continue
            }
            let sha = line[digestRange].lowercased()
            var filename = String(line[fileRange]).trimmingCharacters(in: .whitespaces)
            if filename.hasPrefix("./") {
                filename = String(filename.dropFirst(2))
            }
            if !filename.isEmpty {
                entries.append(SHA256SUMSEntry(sha256: sha, filename: filename))
            }
        }
        return entries
    }

    private static func fetchSiblingSHA256(
        from siblingURL: URL,
        targetFilename: String,
        allowInsecureLocalhost: Bool
    ) async throws -> String? {
        guard let fetched = try? await fetchSmallDocument(
            from: siblingURL,
            allowInsecureLocalhost: allowInsecureLocalhost,
            timeoutSeconds: 10
        ) else {
            return nil
        }
        guard let text = String(data: fetched.data, encoding: .utf8) else { return nil }
        let lines = text.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("#") }
        let entries = parseSHA256SUMSLines(lines)
        if let match = entries.first(where: {
            $0.filename == targetFilename || URL(fileURLWithPath: $0.filename).lastPathComponent == targetFilename
        }) {
            return match.sha256
        }
        return nil
    }

    // MARK: - HTTP Fetching & Streaming Download

    private static func fetchSmallDocument(
        from url: URL,
        allowInsecureLocalhost: Bool,
        timeoutSeconds: TimeInterval = 30
    ) async throws -> (data: Data, finalURL: URL) {
        let delegate = SmallDocumentDelegate(
            allowInsecureLocalhost: allowInsecureLocalhost,
            maxBytes: maxManifestBytes
        )
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeoutSeconds
        config.timeoutIntervalForResource = timeoutSeconds
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                delegate.start(request: request, on: session, continuation: continuation)
            }
        } onCancel: {
            delegate.cancel()
        }
    }

    private static func streamDownload(
        from url: URL,
        to destinationFile: URL,
        allowInsecureLocalhost: Bool,
        onProgress: (@Sendable (ImageDownloadProgress) -> Void)?
    ) async throws -> (sha256: String, bytesReceived: Int64) {
        let delegate = StreamingDownloadDelegate(
            destinationFile: destinationFile,
            allowInsecureLocalhost: allowInsecureLocalhost,
            onProgress: onProgress
        )
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 60 * 60 * 6
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                delegate.start(request: request, on: session, continuation: continuation)
            }
        } onCancel: {
            delegate.cancel()
        }
    }

    private final class SmallDocumentDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        private let allowInsecureLocalhost: Bool
        private let maxBytes: Int64
        private let lock = NSLock()
        private var buffer = Data()
        private var finalURL: URL?
        private var task: URLSessionDataTask?
        private var failure: Error?
        private var continuation: CheckedContinuation<(data: Data, finalURL: URL), Error>?

        init(allowInsecureLocalhost: Bool, maxBytes: Int64) {
            self.allowInsecureLocalhost = allowInsecureLocalhost
            self.maxBytes = maxBytes
        }

        func start(
            request: URLRequest,
            on session: URLSession,
            continuation: CheckedContinuation<(data: Data, finalURL: URL), Error>
        ) {
            lock.lock()
            self.continuation = continuation
            self.finalURL = request.url
            let dataTask = session.dataTask(with: request)
            self.task = dataTask
            lock.unlock()
            dataTask.resume()
        }

        func cancel() {
            lock.lock()
            let t = task
            if failure == nil { failure = CancellationError() }
            lock.unlock()
            t?.cancel()
        }

        private func finish(_ result: Result<(data: Data, finalURL: URL), Error>) {
            lock.lock()
            let cont = continuation
            continuation = nil
            task = nil
            lock.unlock()
            cont?.resume(with: result)
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            guard let target = request.url else {
                lock.lock()
                failure = ImageDownloadError("リダイレクト先 URL が不正です。")
                lock.unlock()
                completionHandler(nil)
                task.cancel()
                return
            }
            do {
                try ImageDownloader.validateRemoteURL(target, allowInsecureLocalhost: allowInsecureLocalhost)
                lock.lock()
                finalURL = target
                lock.unlock()
                completionHandler(request)
            } catch {
                lock.lock()
                failure = error
                lock.unlock()
                completionHandler(nil)
                task.cancel()
            }
        }

        func urlSession(
            _ session: URLSession,
            dataTask: URLSessionDataTask,
            didReceive response: URLResponse,
            completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
        ) {
            guard let http = response as? HTTPURLResponse else {
                lock.lock()
                failure = ImageDownloadError("HTTP 応答を受信できませんでした。")
                lock.unlock()
                completionHandler(.cancel)
                return
            }
            guard http.statusCode == 200 else {
                lock.lock()
                failure = ImageDownloadError(
                    "配布情報の取得に失敗しました（HTTP \(http.statusCode)）。",
                    httpStatusCode: http.statusCode
                )
                lock.unlock()
                completionHandler(.cancel)
                return
            }
            if http.expectedContentLength > maxBytes {
                lock.lock()
                failure = ImageDownloadError("マニフェストのサイズが上限を超えています。")
                lock.unlock()
                completionHandler(.cancel)
                return
            }
            if let url = http.url {
                lock.lock()
                finalURL = url
                lock.unlock()
            }
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            lock.lock()
            if Int64(buffer.count + data.count) > maxBytes {
                failure = ImageDownloadError("マニフェストのサイズが上限を超えています。")
                lock.unlock()
                dataTask.cancel()
                return
            }
            buffer.append(data)
            lock.unlock()
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            lock.lock()
            let recordedFailure = failure
            let data = buffer
            let resolved = finalURL ?? task.originalRequest?.url
            lock.unlock()

            if let recordedFailure {
                finish(.failure(recordedFailure))
            } else if let error {
                if (error as NSError).code == NSURLErrorCancelled {
                    finish(.failure(CancellationError()))
                } else {
                    finish(.failure(ImageDownloadError(
                        "通信エラー: \(error.localizedDescription)",
                        isNetworkError: true
                    )))
                }
            } else if let resolved {
                finish(.success((data, resolved)))
            } else {
                finish(.failure(ImageDownloadError("配布情報を取得できませんでした。")))
            }
        }
    }

    private final class StreamingDownloadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        private let destinationFile: URL
        private let allowInsecureLocalhost: Bool
        private let onProgress: (@Sendable (ImageDownloadProgress) -> Void)?
        private let lock = NSLock()
        private var fileHandle: FileHandle?
        private var hasher = SHA256()
        private var receivedBytes: Int64 = 0
        private var expectedBytes: Int64?
        private var lastProgressReport = Date.distantPast
        private var task: URLSessionDataTask?
        private var failure: Error?
        private var continuation: CheckedContinuation<(sha256: String, bytesReceived: Int64), Error>?

        init(
            destinationFile: URL,
            allowInsecureLocalhost: Bool,
            onProgress: (@Sendable (ImageDownloadProgress) -> Void)?
        ) {
            self.destinationFile = destinationFile
            self.allowInsecureLocalhost = allowInsecureLocalhost
            self.onProgress = onProgress
        }

        func start(
            request: URLRequest,
            on session: URLSession,
            continuation: CheckedContinuation<(sha256: String, bytesReceived: Int64), Error>
        ) {
            do {
                let fd = Darwin.open(destinationFile.path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0o600)
                guard fd >= 0 else {
                    continuation.resume(throwing: ImageDownloadError("一時ダウンロードファイルを作成できません。"))
                    return
                }
                let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                lock.lock()
                self.fileHandle = handle
                self.continuation = continuation
                let dataTask = session.dataTask(with: request)
                self.task = dataTask
                lock.unlock()
                dataTask.resume()
            }
        }

        func cancel() {
            lock.lock()
            let t = task
            if failure == nil { failure = CancellationError() }
            lock.unlock()
            t?.cancel()
        }

        private func closeHandleLocked() {
            if let handle = fileHandle {
                try? handle.close()
                fileHandle = nil
            }
        }

        private func finish(_ result: Result<(sha256: String, bytesReceived: Int64), Error>) {
            lock.lock()
            closeHandleLocked()
            let cont = continuation
            continuation = nil
            task = nil
            lock.unlock()
            cont?.resume(with: result)
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            guard let target = request.url else {
                lock.lock()
                failure = ImageDownloadError("リダイレクト先 URL が不正です。")
                lock.unlock()
                completionHandler(nil)
                task.cancel()
                return
            }
            do {
                try ImageDownloader.validateRemoteURL(target, allowInsecureLocalhost: allowInsecureLocalhost)
                completionHandler(request)
            } catch {
                lock.lock()
                failure = error
                lock.unlock()
                completionHandler(nil)
                task.cancel()
            }
        }

        func urlSession(
            _ session: URLSession,
            dataTask: URLSessionDataTask,
            didReceive response: URLResponse,
            completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
        ) {
            guard let http = response as? HTTPURLResponse else {
                lock.lock()
                failure = ImageDownloadError("HTTP 応答を受信できませんでした。")
                lock.unlock()
                completionHandler(.cancel)
                return
            }
            guard http.statusCode == 200 else {
                lock.lock()
                failure = ImageDownloadError("イメージのダウンロードに失敗しました（HTTP \(http.statusCode)）。")
                lock.unlock()
                completionHandler(.cancel)
                return
            }
            let expected = http.expectedContentLength > 0 ? http.expectedContentLength : nil
            lock.lock()
            expectedBytes = expected
            lock.unlock()
            onProgress?(.downloading(receivedBytes: 0, expectedBytes: expected))
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            lock.lock()
            guard failure == nil, let handle = fileHandle else {
                lock.unlock()
                dataTask.cancel()
                return
            }
            do {
                try handle.write(contentsOf: data)
                hasher.update(data: data)
                receivedBytes += Int64(data.count)
                let now = Date()
                let shouldReport = now.timeIntervalSince(lastProgressReport) >= 0.1
                let currentReceived = receivedBytes
                let currentExpected = expectedBytes
                if shouldReport { lastProgressReport = now }
                lock.unlock()
                if shouldReport {
                    onProgress?(.downloading(receivedBytes: currentReceived, expectedBytes: currentExpected))
                }
            } catch {
                failure = ImageDownloadError("ダウンロードの書き込みに失敗しました: \(error.localizedDescription)")
                lock.unlock()
                dataTask.cancel()
            }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            lock.lock()
            closeHandleLocked()
            let recordedFailure = failure
            let total = receivedBytes
            let expected = expectedBytes
            let digestHex = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            lock.unlock()

            if let recordedFailure {
                finish(.failure(recordedFailure))
            } else if let error {
                if (error as NSError).code == NSURLErrorCancelled {
                    finish(.failure(CancellationError()))
                } else {
                    finish(.failure(ImageDownloadError("ダウンロードエラー: \(error.localizedDescription)")))
                }
            } else {
                onProgress?(.downloading(receivedBytes: total, expectedBytes: expected))
                finish(.success((digestHex, total)))
            }
        }
    }

    // MARK: - Safe ZIP Inspection, Extraction & Post-Extraction Audit

    private static func readUInt16LE(_ data: Data, at offset: Int) -> UInt16 {
        UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
    }

    private static func readUInt32LE(_ data: Data, at offset: Int) -> UInt32 {
        UInt32(data[offset])
            | (UInt32(data[offset + 1]) << 8)
            | (UInt32(data[offset + 2]) << 16)
            | (UInt32(data[offset + 3]) << 24)
    }

    private static func readUInt64LE(_ data: Data, at offset: Int) -> UInt64 {
        let low = UInt64(readUInt32LE(data, at: offset))
        let high = UInt64(readUInt32LE(data, at: offset + 4))
        return low | (high << 32)
    }

    static func validateZipArchive(at zipURL: URL, destinationRoot: URL) throws {
        let handle = try FileHandle(forReadingFrom: zipURL)
        defer { try? handle.close() }

        let fileSize = try handle.seekToEnd()
        guard fileSize >= 22 else {
            throw ImageDownloadError("有効な ZIP アーカイブではありません。")
        }

        let tailSize = min(fileSize, UInt64(65_557))
        let tailStart = fileSize - tailSize
        try handle.seek(toOffset: tailStart)
        let tail = try handle.read(upToCount: Int(tailSize)) ?? Data()

        // Find End of Central Directory (0x06054b50) scanning backwards.
        var eocdIndex: Int?
        if tail.count >= 22 {
            var i = tail.count - 22
            while i >= 0 {
                if readUInt32LE(tail, at: i) == 0x0605_4b50 {
                    let commentLen = Int(readUInt16LE(tail, at: i + 20))
                    if i + 22 + commentLen == tail.count {
                        eocdIndex = i
                        break
                    }
                }
                i -= 1
            }
        }
        guard let eocdIndex else {
            throw ImageDownloadError("ZIP アーカイブの終端レコードが見つかりません。")
        }

        var entryCount = UInt64(readUInt16LE(tail, at: eocdIndex + 10))
        var cdSize = UInt64(readUInt32LE(tail, at: eocdIndex + 12))
        var cdOffset = UInt64(readUInt32LE(tail, at: eocdIndex + 16))
        let eocdFileOffset = tailStart + UInt64(eocdIndex)

        if entryCount == 0xFFFF || cdSize == 0xFFFF_FFFF || cdOffset == 0xFFFF_FFFF {
            guard eocdFileOffset >= 20 else {
                throw ImageDownloadError("ZIP64 レコードが不正です。")
            }
            try handle.seek(toOffset: eocdFileOffset - 20)
            guard let locator = try handle.read(upToCount: 20), locator.count == 20,
                  readUInt32LE(locator, at: 0) == 0x0706_4b50 else {
                throw ImageDownloadError("ZIP64 ロケータが見つかりません。")
            }
            let zip64EOCDOffset = readUInt64LE(locator, at: 8)
            guard zip64EOCDOffset + 56 <= fileSize else {
                throw ImageDownloadError("ZIP64 終端レコードのオフセットが不正です。")
            }
            try handle.seek(toOffset: zip64EOCDOffset)
            guard let z64 = try handle.read(upToCount: 56), z64.count == 56,
                  readUInt32LE(z64, at: 0) == 0x0606_4b50 else {
                throw ImageDownloadError("ZIP64 終端レコードが不正です。")
            }
            entryCount = readUInt64LE(z64, at: 32)
            cdSize = readUInt64LE(z64, at: 40)
            cdOffset = readUInt64LE(z64, at: 48)
        }

        guard entryCount > 0, entryCount <= UInt64(maxZipEntries),
              cdSize <= 64 * 1024 * 1024,
              cdOffset <= fileSize, cdSize <= fileSize - cdOffset else {
            throw ImageDownloadError("ZIP 中央ディレクトリの構成が不正です。")
        }

        try handle.seek(toOffset: cdOffset)
        guard let cdData = try handle.read(upToCount: Int(cdSize)), UInt64(cdData.count) == cdSize else {
            throw ImageDownloadError("ZIP 中央ディレクトリを読み込めませんでした。")
        }

        let canonicalDestRoot = destinationRoot.resolvingSymlinksInPath().standardizedFileURL.path
        var cursor = 0
        for _ in 0..<entryCount {
            guard cursor + 46 <= cdData.count,
                  readUInt32LE(cdData, at: cursor) == 0x0201_4b50 else {
                throw ImageDownloadError("ZIP 中央ディレクトリエントリが破損しています。")
            }

            let flags = readUInt16LE(cdData, at: cursor + 8)
            guard (flags & 0x0001) == 0 else {
                throw ImageDownloadError("暗号化された ZIP エントリは展開できません。")
            }

            let compressedSize32 = readUInt32LE(cdData, at: cursor + 20)
            let uncompressedSize32 = readUInt32LE(cdData, at: cursor + 24)
            let nameLen = Int(readUInt16LE(cdData, at: cursor + 28))
            let extraLen = Int(readUInt16LE(cdData, at: cursor + 30))
            let commentLen = Int(readUInt16LE(cdData, at: cursor + 32))
            let externalAttr = readUInt32LE(cdData, at: cursor + 38)
            var localHeaderOffset = UInt64(readUInt32LE(cdData, at: cursor + 42))

            let nameStart = cursor + 46
            let extraStart = nameStart + nameLen
            let nextCursor = extraStart + extraLen + commentLen
            guard nextCursor <= cdData.count else {
                throw ImageDownloadError("ZIP エントリの長さが不正です。")
            }

            let nameData = cdData.subdata(in: nameStart..<extraStart)
            guard let entryName = String(data: nameData, encoding: .utf8), !entryName.isEmpty else {
                throw ImageDownloadError("ZIP エントリ名が不正です。")
            }

            // Reject symlinks and special file types from POSIX mode bits.
            let posixType = (externalAttr >> 16) & 0o170000
            if posixType == 0o120000 {
                throw ImageDownloadError("安全上の理由により、シンボリックリンクを含む ZIP は拒否しました（\(entryName)）。")
            }
            if posixType != 0 && posixType != 0o100000 && posixType != 0o040000 {
                throw ImageDownloadError("安全上の理由により、特殊ファイルを含む ZIP は拒否しました（\(entryName)）。")
            }

            // Reject Zip Slip (absolute paths, backslashes, NUL bytes, `..` traversal).
            try validateSafeArchiveEntryPath(entryName, destinationRootPath: canonicalDestRoot)

            // Resolve ZIP64 local header offset if needed.
            if localHeaderOffset == 0xFFFF_FFFF {
                let extraData = cdData.subdata(in: extraStart..<(extraStart + extraLen))
                localHeaderOffset = try parseZip64LocalOffset(
                    extra: extraData,
                    needsUncompressed: uncompressedSize32 == 0xFFFF_FFFF,
                    needsCompressed: compressedSize32 == 0xFFFF_FFFF
                )
            }

            // Verify matching Local File Header filename (defends against CD/LFH mismatch).
            guard localHeaderOffset + 30 <= fileSize else {
                throw ImageDownloadError("ZIP ローカルヘッダのオフセットが不正です。")
            }
            try handle.seek(toOffset: localHeaderOffset)
            guard let lfh = try handle.read(upToCount: 30), lfh.count == 30,
                  readUInt32LE(lfh, at: 0) == 0x0403_4b50 else {
                throw ImageDownloadError("ZIP ローカルヘッダが破損しています。")
            }
            let lfhNameLen = Int(readUInt16LE(lfh, at: 26))
            guard lfhNameLen == nameData.count,
                  let lfhNameData = try handle.read(upToCount: lfhNameLen),
                  lfhNameData == nameData else {
                throw ImageDownloadError("ZIP ヘッダ間でファイル名が一致しません（\(entryName)）。")
            }

            cursor = nextCursor
        }
    }

    private static func parseZip64LocalOffset(
        extra: Data,
        needsUncompressed: Bool,
        needsCompressed: Bool
    ) throws -> UInt64 {
        var idx = 0
        while idx + 4 <= extra.count {
            let headerID = readUInt16LE(extra, at: idx)
            let fieldSize = Int(readUInt16LE(extra, at: idx + 2))
            let fieldStart = idx + 4
            guard fieldStart + fieldSize <= extra.count else { break }
            if headerID == 0x0001 {
                var offset = fieldStart
                if needsUncompressed { offset += 8 }
                if needsCompressed { offset += 8 }
                guard offset + 8 <= fieldStart + fieldSize else {
                    throw ImageDownloadError("ZIP64 拡張フィールドが不正です。")
                }
                return readUInt64LE(extra, at: offset)
            }
            idx = fieldStart + fieldSize
        }
        throw ImageDownloadError("ZIP64 ローカルヘッダオフセットが見つかりません。")
    }

    private static func validateSafeArchiveEntryPath(_ entryName: String, destinationRootPath: String) throws {
        if entryName.contains("\0") || entryName.contains("\\") || entryName.hasPrefix("/") || entryName.hasPrefix("~") {
            throw ImageDownloadError("安全上の理由により、不正なパスを含む ZIP は拒否しました（\(entryName)）。")
        }
        let components = entryName.split(separator: "/", omittingEmptySubsequences: false)
        for (idx, component) in components.enumerated() {
            if component == ".." {
                throw ImageDownloadError("安全上の理由により、ディレクトリ外へのパスを含む ZIP は拒否しました（\(entryName)）。")
            }
            if component.isEmpty && idx != components.count - 1 {
                throw ImageDownloadError("安全上の理由により、不正なパスを含む ZIP は拒否しました（\(entryName)）。")
            }
        }
        let candidate = URL(fileURLWithPath: destinationRootPath, isDirectory: true)
            .appendingPathComponent(entryName)
            .standardizedFileURL
            .path
        let prefix = destinationRootPath.hasSuffix("/") ? destinationRootPath : destinationRootPath + "/"
        guard candidate == destinationRootPath || candidate.hasPrefix(prefix) else {
            throw ImageDownloadError("安全上の理由により、展開先外を指す ZIP エントリを拒否しました（\(entryName)）。")
        }
    }

    private final class ExtractionState: @unchecked Sendable {
        let lock = NSLock()
        var cancelled = false
        var finished = false
    }

    private static func extractZipArchive(at zipURL: URL, to destinationDir: URL) async throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        process.arguments = [
            "-xf", zipURL.path,
            "-C", destinationDir.path,
            "--no-same-owner",
            "--no-same-permissions",
        ]
        let stderrPipe = Pipe()
        process.standardOutput = FileHandle.nullDevice
        process.standardError = stderrPipe
        let state = ExtractionState()

        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                process.terminationHandler = { proc in
                    state.lock.lock()
                    if state.finished {
                        state.lock.unlock()
                        return
                    }
                    state.finished = true
                    let wasCancelled = state.cancelled
                    state.lock.unlock()

                    if wasCancelled {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    if proc.terminationStatus == 0 {
                        continuation.resume()
                    } else {
                        let data = stderrPipe.fileHandleForReading.readDataToEndOfFile()
                        let detail = String(data: data, encoding: .utf8)?
                            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        let message = detail.isEmpty
                            ? "ZIP アーカイブの展開に失敗しました（終了コード \(proc.terminationStatus)）。"
                            : "ZIP アーカイブの展開に失敗しました: \(detail)"
                        continuation.resume(throwing: ImageDownloadError(message))
                    }
                }
                do {
                    try process.run()
                } catch {
                    state.lock.lock()
                    let alreadyFinished = state.finished
                    state.finished = true
                    state.lock.unlock()
                    if !alreadyFinished {
                        continuation.resume(throwing: ImageDownloadError("展開プロセスを起動できませんでした: \(error.localizedDescription)"))
                    }
                }
            }
        } onCancel: {
            state.lock.lock()
            state.cancelled = true
            state.lock.unlock()
            if process.isRunning {
                process.terminate()
            }
        }
    }

    private static func auditExtractedTree(root: URL) throws {
        let files = FileManager.default
        let canonicalRoot = root.resolvingSymlinksInPath().standardizedFileURL.path
        let prefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"
        guard let enumerator = files.enumerator(
            at: root,
            includingPropertiesForKeys: [.isSymbolicLinkKey, .isRegularFileKey, .isDirectoryKey],
            options: []
        ) else {
            throw ImageDownloadError("展開後のディレクトリを検証できませんでした。")
        }

        for case let itemURL as URL in enumerator {
            var st = stat()
            guard lstat(itemURL.path, &st) == 0 else {
                throw ImageDownloadError("展開後のファイル情報を取得できませんでした。")
            }
            let fileType = st.st_mode & S_IFMT
            if fileType == S_IFLNK {
                throw ImageDownloadError("展開後にシンボリックリンクが検出されたため中止しました。")
            }
            guard fileType == S_IFREG || fileType == S_IFDIR else {
                throw ImageDownloadError("展開後に通常ファイル以外のエントリが検出されたため中止しました。")
            }
            let resolved = itemURL.resolvingSymlinksInPath().standardizedFileURL.path
            guard resolved.hasPrefix(prefix) else {
                throw ImageDownloadError("展開後のファイルが展開先ディレクトリ外を指しています。")
            }
        }
    }

    private static func locateAndValidateImage(
        in stagingDir: URL,
        fixture: Bool
    ) throws -> (imageDir: URL, relativePath: String, apiLevel: String, tagId: String) {
        let files = FileManager.default
        var candidates: [(URL, String)] = [
            (stagingDir, "."),
            (stagingDir.appendingPathComponent("arm64-v8a", isDirectory: true), "arm64-v8a"),
        ]

        if let topEntries = try? files.contentsOfDirectory(
            at: stagingDir,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) {
            let subdirs = topEntries.filter {
                (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
                    && $0.lastPathComponent != "__MACOSX"
            }
            if subdirs.count == 1, let only = subdirs.first, only.lastPathComponent != "arm64-v8a" {
                candidates.append((only, only.lastPathComponent))
                candidates.append((
                    only.appendingPathComponent("arm64-v8a", isDirectory: true),
                    "\(only.lastPathComponent)/arm64-v8a"
                ))
            }
        }

        var lastError: Error?
        for (candidate, relPath) in candidates {
            let props = candidate.appendingPathComponent("source.properties")
            guard files.fileExists(atPath: props.path) else { continue }
            do {
                let (api, tag) = try Instance.validateImage(at: candidate, fixture: fixture)
                return (candidate, relPath, api, tag)
            } catch {
                lastError = error
            }
        }

        if let lastError {
            throw ImageDownloadError(lastError.localizedDescription)
        }
        throw ImageDownloadError(
            fixture
                ? "アーカイブ内に有効な ARM64 SDK default イメージが見つかりません。"
                : "アーカイブ内に有効な Awai OS ARM64 イメージ（source.properties / system.img 等）が見つかりません。"
        )
    }
}
