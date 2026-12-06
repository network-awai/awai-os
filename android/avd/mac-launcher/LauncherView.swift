import AppKit
import SwiftUI

enum ImageSourceMode: String, CaseIterable {
    case web = "web"
    case local = "local"

    var title: String {
        switch self {
        case .web: "Web からダウンロード"
        case .local: "ローカルフォルダ"
        }
    }
}

enum CatalogLoadState: Equatable {
    case idle
    case loading
    case loaded([VMBuildEntry])
    case empty(String)
    case failed(String)
}

struct LauncherView: View {
    @AppStorage("imageSourceMode") private var imageSourceMode = ImageSourceMode.web
    @AppStorage("catalogURL") private var catalogURL = ImageDownloader.defaultCatalogURLString
    @AppStorage("selectedBuildID") private var selectedBuildID = ""
    @AppStorage("imageURL") private var imageURL = ""
    @AppStorage("imageSHA256") private var imageSHA256 = ""
    @AppStorage("imagePath") private var imagePath = ""
    @AppStorage("storagePath") private var storagePath = ""
    @AppStorage("cpu") private var cpu = 4
    @AppStorage("ramMiB") private var ramMiB = 3584
    @AppStorage("diskGiB") private var diskGiB = 8
    @AppStorage("graphics") private var graphics = Graphics.software

    @State private var running: RunningInstance?
    @State private var status = ""
    @State private var logURL: URL?
    @State private var downloadTask: Task<Void, Never>?
    @State private var downloadProgress: ImageDownloadProgress?
    @State private var preparedReceipt: ImageCacheReceipt?
    @State private var catalogState: CatalogLoadState = .idle
    @State private var catalogTask: Task<Void, Never>?
    @State private var hasAutoFetchedCatalog = false
    @State private var hasLoadedCatalogOnce = false

    private var isDownloading: Bool { downloadTask != nil }
    private var isLoadingCatalog: Bool { catalogState == .loading }

    private var catalogBuilds: [VMBuildEntry] {
        if case let .loaded(builds) = catalogState {
            return builds
        }
        return []
    }

    private var selectedBuild: VMBuildEntry? {
        catalogBuilds.first { $0.id == selectedBuildID }
    }

    private var cacheDestinationLabel: String {
        if storagePath.isEmpty {
            return ImageDownloader.cacheRoot(storageDirectory: nil).path
        }
        return ImageDownloader.cacheRoot(storageDirectory: URL(fileURLWithPath: storagePath)).path
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Awai OS").font(.largeTitle.bold())
            Form {
                Picker("イメージ取得元", selection: $imageSourceMode) {
                    ForEach(ImageSourceMode.allCases, id: \.self) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .disabled(running != nil || isDownloading)

                if imageSourceMode == .web {
                    webImageSection
                } else {
                    folderRow("ARM64 イメージ", path: $imagePath, buttonTitle: "ローカルフォルダを選択…")
                        .disabled(running != nil || isDownloading)
                }

                folderRow("VM の保存先", path: $storagePath, buttonTitle: "選択…")
                    .disabled(running != nil || isDownloading)

                if let policy = UIPolicy.bundled,
                   let disk = policy.resources["disk"],
                   let cores = policy.resources["cpu"],
                   let memory = policy.resources["ram"] {
                    ResourceGauge(rule: disk, maximum: disk.max, capacity: availableDiskGiB, value: $diskGiB)
                    ResourceGauge(rule: cores, maximum: Instance.maxCPU, capacity: Instance.maxCPU, value: $cpu)
                    ResourceGauge(rule: memory, maximum: Instance.maxRAM, capacity: Instance.maxRAM, value: $ramMiB)
                } else {
                    Text("UI 設定を読み込めませんでした。")
                }
                Picker("描画モード", selection: $graphics) {
                    ForEach(Graphics.allCases, id: \.self) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .disabled(running != nil || isDownloading)
            }
            .disabled(running != nil)

            ForecastView(forecast: Forecast(cpu: cpu, memoryMiB: ramMiB, diskGiB: diskGiB))

            if !status.isEmpty {
                Text(status).foregroundStyle(.secondary).textSelection(.enabled)
            }

            HStack {
                if let logURL {
                    Button("ログを表示") { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }
                }
                Spacer()
                Button("停止") { running?.process.terminate() }.disabled(running == nil)
                Button("起動") { start() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(running != nil || isDownloading || imagePath.isEmpty || storagePath.isEmpty || UIPolicy.bundled == nil)
            }
        }
        .padding(26)
        .frame(width: 600)
        .onAppear {
            refreshPreparedReceipt()
            if imageSourceMode == .web && !hasAutoFetchedCatalog {
                hasAutoFetchedCatalog = true
                fetchCatalog(isAutoFetch: true)
            }
        }
        .onDisappear {
            catalogTask?.cancel()
            catalogTask = nil
        }
        .onChange(of: imageSourceMode) { _, newMode in
            if newMode == .web && !hasAutoFetchedCatalog {
                hasAutoFetchedCatalog = true
                fetchCatalog(isAutoFetch: true)
            }
        }
        .onChange(of: imagePath) { refreshPreparedReceipt() }
        .onChange(of: imageURL) { _, newURL in
            let trimmed = newURL.trimmingCharacters(in: .whitespacesAndNewlines)
            if let current = selectedBuild, current.url != trimmed {
                selectedBuildID = ""
            }
        }
        .task(id: running?.process.processIdentifier) {
            guard let running else { return }
            while running.process.isRunning {
                try? await Task.sleep(for: .milliseconds(500))
                if Task.isCancelled { return }
            }
            status = running.process.terminationStatus == 0 ? "停止しました。" :
                "Emulator が終了しました（\(running.process.terminationStatus)）。ログを確認してください。"
            self.running = nil
        }
    }

    @ViewBuilder
    private var webImageSection: some View {
        LabeledContent("バージョン一覧（ota.awai.network）") {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    TextField(
                        "カタログ URL",
                        text: $catalogURL,
                        prompt: Text(ImageDownloader.defaultCatalogURLString)
                    )
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .disabled(running != nil || isDownloading || isLoadingCatalog)
                    .accessibilityLabel("ota.awai.network カタログ URL")

                    Button(hasLoadedCatalogOnce ? "再読込" : "バージョン一覧を取得") {
                        fetchCatalog(isAutoFetch: false)
                    }
                    .disabled(
                        running != nil
                            || isDownloading
                            || isLoadingCatalog
                            || catalogURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                    .accessibilityLabel("バージョン一覧を取得")
                }

                switch catalogState {
                case .idle:
                    EmptyView()
                case .loading:
                    HStack(spacing: 6) {
                        ProgressView()
                            .controlSize(.small)
                        Text("バージョン一覧を取得中…")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                case .loaded:
                    EmptyView()
                case let .empty(message):
                    Label(message, systemImage: "info.circle")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                case let .failed(message):
                    Label(message, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }

        if !catalogBuilds.isEmpty {
            Picker("バージョン選択", selection: $selectedBuildID) {
                if selectedBuildID.isEmpty {
                    Text("バージョンを選択…").tag("")
                }
                ForEach(catalogBuilds) { build in
                    Text(build.displayLabel).tag(build.id)
                }
            }
            .pickerStyle(.menu)
            .disabled(running != nil || isDownloading)
            .accessibilityLabel("ダウンロードする ARM64 VM バージョンを選択")
            .onChange(of: selectedBuildID) { _, newID in
                applySelectedBuild(id: newID)
            }

            if let notes = selectedBuild?.notes, !notes.isEmpty {
                LabeledContent("リリースノート") {
                    Text(notes)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }

        TextField(
            "イメージ URL",
            text: $imageURL,
            prompt: Text("https://.../awai-arm64-avd.zip または manifest.json")
        )
        .textFieldStyle(.roundedBorder)
        .disabled(running != nil || isDownloading)
        .accessibilityLabel("ARM64 イメージのダウンロード URL")

        TextField(
            "SHA-256（任意）",
            text: $imageSHA256,
            prompt: Text("64 文字の 16 進数（省略時はマニフェスト / SHA256SUMS を参照）")
        )
        .textFieldStyle(.roundedBorder)
        .disabled(running != nil || isDownloading)
        .accessibilityLabel("期待される SHA-256 ダイジェスト")

        LabeledContent("準備") {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Button("ダウンロードして準備") { startDownload() }
                        .disabled(
                            running != nil
                                || isDownloading
                                || imageURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        )
                        .accessibilityLabel("ARM64 イメージをダウンロードして準備")

                    if isDownloading {
                        Button("キャンセル") { cancelDownload() }
                            .accessibilityLabel("ダウンロードをキャンセル")
                    }
                }

                if let downloadProgress {
                    if let fraction = downloadProgress.fractionCompleted {
                        ProgressView(value: fraction)
                            .progressViewStyle(.linear)
                    } else {
                        ProgressView()
                            .progressViewStyle(.linear)
                    }
                    Text(downloadProgress.statusText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                } else {
                    Text("展開先: \(cacheDestinationLabel)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(cacheDestinationLabel)
                }
            }
        }

        if !imagePath.isEmpty {
            LabeledContent("準備済みイメージ") {
                VStack(alignment: .leading, spacing: 4) {
                    Text(imagePath)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(imagePath)

                    if let receipt = preparedReceipt {
                        if receipt.digestVerified {
                            Label(
                                "SHA-256 検証済み（\(receipt.sha256.prefix(12))… · API \(receipt.apiLevel)）",
                                systemImage: "checkmark.seal.fill"
                            )
                            .font(.caption)
                            .foregroundStyle(.green)
                        } else {
                            Label(
                                "未検証: SHA-256 が未指定です（\(receipt.sha256.prefix(12))… · API \(receipt.apiLevel)）",
                                systemImage: "exclamationmark.triangle.fill"
                            )
                            .font(.caption)
                            .foregroundStyle(.orange)
                        }
                    }
                }
            }
        }
    }

    private var availableDiskGiB: Int? {
        guard !storagePath.isEmpty,
              let space = try? URL(fileURLWithPath: storagePath)
                  .resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity else { return nil }
        return space / 1_073_741_824
    }

    private func folderRow(_ title: String, path: Binding<String>, buttonTitle: String) -> some View {
        LabeledContent(title) {
            Text(path.wrappedValue.isEmpty ? "未選択" : path.wrappedValue)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(path.wrappedValue)
            Button(buttonTitle) {
                let panel = NSOpenPanel()
                panel.canChooseFiles = false
                panel.canChooseDirectories = true
                panel.canCreateDirectories = true
                if panel.runModal() == .OK, let url = panel.url {
                    path.wrappedValue = url.resolvingSymlinksInPath().path
                }
            }
            .accessibilityLabel("\(title)を選択")
        }
    }

    private func refreshPreparedReceipt() {
        guard !imagePath.isEmpty else {
            preparedReceipt = nil
            return
        }
        preparedReceipt = ImageDownloader.readReceipt(near: URL(fileURLWithPath: imagePath))
    }

    private func applySelectedBuild(id: String) {
        guard !id.isEmpty, let build = catalogBuilds.first(where: { $0.id == id }) else {
            return
        }
        imageURL = build.url
        imageSHA256 = build.sha256
    }

    private func fetchCatalog(isAutoFetch: Bool) {
        catalogTask?.cancel()
        let rawURL = catalogURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawURL.isEmpty else { return }
        let hostLabel = URL(string: rawURL)?.host ?? "ota.awai.network"

        catalogState = .loading

        catalogTask = Task {
            do {
                let catalog = try await ImageDownloader.fetchCatalog(
                    urlString: rawURL,
                    allowInsecureLocalhost: false
                )
                try Task.checkCancellation()
                await MainActor.run {
                    hasLoadedCatalogOnce = true
                    catalogTask = nil
                    if catalog.builds.isEmpty {
                        catalogState = .empty(
                            "\(hostLabel) に公開済みの ARM64 VM バージョンはまだありません。任意の URL またはローカルフォルダを指定できます。"
                        )
                        return
                    }
                    catalogState = .loaded(catalog.builds)
                    let trimmedImageURL = imageURL.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let existing = catalog.builds.first(where: { $0.id == selectedBuildID }) {
                        if trimmedImageURL.isEmpty || !isAutoFetch {
                            imageURL = existing.url
                            imageSHA256 = existing.sha256
                        }
                    } else if let matchingURL = catalog.builds.first(where: { $0.url == trimmedImageURL }) {
                        selectedBuildID = matchingURL.id
                        if imageSHA256.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            imageSHA256 = matchingURL.sha256
                        }
                    } else if trimmedImageURL.isEmpty || !isAutoFetch {
                        let newest = catalog.builds[0]
                        selectedBuildID = newest.id
                        imageURL = newest.url
                        imageSHA256 = newest.sha256
                    } else {
                        selectedBuildID = ""
                    }
                }
            } catch is CancellationError {
                await MainActor.run {
                    if catalogState == .loading {
                        catalogState = .idle
                    }
                    catalogTask = nil
                }
            } catch let error as ImageDownloadError {
                await MainActor.run {
                    hasLoadedCatalogOnce = true
                    catalogTask = nil
                    if error.httpStatusCode == 404 {
                        catalogState = .empty(
                            "\(hostLabel) に公開済みの ARM64 VM バージョンはまだありません（HTTP 404）。任意の URL またはローカルフォルダを指定できます。"
                        )
                    } else if error.isNetworkError {
                        catalogState = .empty(
                            "\(hostLabel) に接続できませんでした（オフラインまたは未公開）。任意の URL またはローカルフォルダを指定できます。"
                        )
                    } else {
                        catalogState = .failed(error.localizedDescription)
                    }
                }
            } catch {
                await MainActor.run {
                    hasLoadedCatalogOnce = true
                    catalogTask = nil
                    catalogState = .failed(error.localizedDescription)
                }
            }
        }
    }

    private func startDownload() {
        guard downloadTask == nil else { return }
        let targetURL = imageURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let expectedDigest = imageSHA256.trimmingCharacters(in: .whitespacesAndNewlines)
        let storageURL = storagePath.isEmpty ? nil : URL(fileURLWithPath: storagePath, isDirectory: true)

        status = ""
        downloadProgress = .resolving

        downloadTask = Task {
            do {
                let result = try await ImageDownloader.prepare(
                    urlString: targetURL,
                    expectedSHA256: expectedDigest.isEmpty ? nil : expectedDigest,
                    storageDirectory: storageURL,
                    allowInsecureLocalhost: false,
                    fixture: false
                ) { progress in
                    Task { @MainActor in
                        self.downloadProgress = progress
                    }
                }
                await MainActor.run {
                    imagePath = result.imagePath
                    refreshPreparedReceipt()
                    if result.digestVerified {
                        status = result.fromCache
                            ? "検証済みのキャッシュ済みイメージを読み込みました（API \(result.apiLevel)）。起動できます。"
                            : "イメージをダウンロードして検証しました（API \(result.apiLevel)）。起動できます。"
                    } else {
                        status = "警告: SHA-256 が未指定のためダイジェスト未検証のままイメージを準備しました（API \(result.apiLevel)、SHA-256: \(result.sha256.prefix(16))…）。配布元を確認してから起動してください。"
                    }
                    downloadProgress = nil
                    downloadTask = nil
                }
            } catch is CancellationError {
                await MainActor.run {
                    status = "ダウンロードをキャンセルしました。"
                    downloadProgress = nil
                    downloadTask = nil
                }
            } catch {
                await MainActor.run {
                    status = error.localizedDescription
                    downloadProgress = nil
                    downloadTask = nil
                }
            }
        }
    }

    private func cancelDownload() {
        downloadTask?.cancel()
    }

    private func start() {
        do {
            let instance = Instance(image: URL(fileURLWithPath: imagePath), storage: URL(fileURLWithPath: storagePath),
                                    cpu: cpu, ramMiB: ramMiB, diskGiB: diskGiB, gpu: graphics)
            let launch = try instance.start()
            running = launch
            logURL = launch.logURL
            status = "Emulator を起動しました。初回設定は Awai OS のウインドウで行います。"
        } catch {
            status = error.localizedDescription
        }
    }
}
