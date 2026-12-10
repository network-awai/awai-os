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
    @AppStorage("graphics") private var graphics = Graphics.host
    @AppStorage("vulkanICD") private var vulkanICD = VulkanICD.defaultICD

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

    // Guest GPU / Vulkan Paravirtualization state
    @State private var guestGPUReport: GuestGPUProbeReport?
    @State private var guestGPUError: String?
    @State private var guestGPUStatusMessage = ""
    @State private var isProbingGPU = false
    @State private var gpuProbeTask: Task<Void, Never>?
    @State private var guestMonitorTask: Task<Void, Never>?

    // Awai Drive Storage state
    @State private var driveStorageReport: DriveStorageValidationReport?
    @State private var driveStorageError: String?
    @State private var externalCandidate: ExternalDriveCandidate?

    private var isDownloading: Bool { downloadTask != nil }
    private var isLoadingCatalog: Bool { catalogState == .loading }
    private var isStorageBlocked: Bool { driveStorageError != nil }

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
        VStack(alignment: .leading, spacing: 14) {
            Text("Awai OS").font(.largeTitle.bold())

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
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
                            folderRow("ARM64 イメージ", path: $imagePath, buttonTitle: "ローカルフォルダを選択…", validateAsDriveStorage: false)
                                .disabled(running != nil || isDownloading)
                        }

                        folderRow("VM の保存先", path: $storagePath, buttonTitle: "選択…", validateAsDriveStorage: true)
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

                        if graphics == .host {
                            Picker("Vulkan ICD", selection: $vulkanICD) {
                                ForEach(VulkanICD.allCases, id: \.self) { icd in
                                    Text(icd.title).tag(icd)
                                }
                            }
                            .disabled(running != nil || isDownloading)
                            .accessibilityLabel("ホスト GPU の Vulkan ICD を選択")
                        }
                    }
                    .disabled(running != nil)

                    driveStorageSection
                    guestGPUSection
                    ForecastView(forecast: Forecast(cpu: cpu, memoryMiB: ramMiB, diskGiB: diskGiB))
                }
                .padding(.trailing, 4)
            }
            .frame(maxHeight: 620)

            if !status.isEmpty {
                Text(status).foregroundStyle(.secondary).textSelection(.enabled)
            }

            HStack {
                if let logURL {
                    Button("ログを表示") { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }
                }
                Spacer()
                Button("停止") { stopVM() }.disabled(running == nil)
                Button("起動") { start() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(
                        running != nil
                            || isDownloading
                            || imagePath.isEmpty
                            || storagePath.isEmpty
                            || isStorageBlocked
                            || UIPolicy.bundled == nil
                    )
            }
        }
        .padding(24)
        .frame(width: 620)
        .onAppear {
            refreshPreparedReceipt()
            refreshDriveStorageStatus()
            refreshGuestGPUProbe(serial: running?.adbSerial)
            if imageSourceMode == .web && !hasAutoFetchedCatalog {
                hasAutoFetchedCatalog = true
                fetchCatalog(isAutoFetch: true)
            }
        }
        .onDisappear {
            catalogTask?.cancel()
            catalogTask = nil
            gpuProbeTask?.cancel()
            gpuProbeTask = nil
            guestMonitorTask?.cancel()
            guestMonitorTask = nil
        }
        .onChange(of: imageSourceMode) { _, newMode in
            if newMode == .web && !hasAutoFetchedCatalog {
                hasAutoFetchedCatalog = true
                fetchCatalog(isAutoFetch: true)
            }
        }
        .onChange(of: imagePath) { refreshPreparedReceipt() }
        .onChange(of: storagePath) { refreshDriveStorageStatus() }
        .onChange(of: graphics) { refreshGuestGPUProbe(serial: running?.adbSerial) }
        .onChange(of: vulkanICD) { refreshGuestGPUProbe(serial: running?.adbSerial) }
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
            guestMonitorTask?.cancel()
            guestMonitorTask = nil
            guestGPUStatusMessage = ""
            refreshGuestGPUProbe(serial: nil)
            status = running.process.terminationStatus == 0 ? "停止しました。" :
                "Emulator が終了しました（\(running.process.terminationStatus)）。ログを確認してください。"
            self.running = nil
        }
    }

    @ViewBuilder
    private var driveStorageSection: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 8) {
                    Label("ストレージ（Awai Drive 連携）", systemImage: "externaldrive.fill")
                        .font(.headline)
                    Spacer()
                    if let report = driveStorageReport {
                        let volumeKind = report.volume.isExternalVolume ? "外付け SSD" : "内蔵"
                        let cs = report.volume.caseSensitive ? " · Case-sensitive" : ""
                        Label("APFS · \(volumeKind)\(cs)", systemImage: "checkmark.seal.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.green)
                            .accessibilityLabel("APFS ボリューム確認済み")
                    } else if driveStorageError != nil {
                        Label("使用不可", systemImage: "exclamationmark.octagon.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.red)
                    } else {
                        Text("未選択")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let errorText = driveStorageError {
                    Label(errorText, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let report = driveStorageReport {
                    HStack(spacing: 12) {
                        Text("空き容量: \(String(format: "%.1f", report.volume.freeGiB)) GiB")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                        Text(report.driveStorageMetadataReady ? "drive-storage.json 準備済み" : "起動時に drive-storage.json を生成")
                            .font(.caption)
                            .foregroundStyle(report.driveStorageMetadataReady ? Color.green : Color.secondary)
                    }
                    Text("モデルキャッシュ: \(report.storageRoot)/Awai Drive/models（e2ee-yataverse-local-cache）")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help("\(report.storageRoot)/Awai Drive/models")
                } else {
                    Text("APFS ボリューム上のフォルダを選択してください（sparsebundle / exFAT は拒否されます）。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let candidate = externalCandidate {
                    HStack(spacing: 8) {
                        Button("外付け APFS SSD を使用（\(candidate.volumeName)）") {
                            applyExternalDriveCandidate(candidate)
                        }
                        .disabled(running != nil || isDownloading)
                        .accessibilityLabel("外付け APFS SSD \(candidate.recommendedStoragePath) を Awai Drive ストレージに設定")

                        Text("\(candidate.recommendedStoragePath)（空き \(String(format: "%.0f", candidate.freeGiB)) GiB）")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .help(candidate.recommendedStoragePath)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private var guestGPUSection: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 8) {
                    Label("ゲスト GPU（Vulkan 準仮想化 / Metal）", systemImage: "cpu.fill")
                        .font(.headline)
                    Spacer()
                    if graphics == .host, let report = guestGPUReport, report.hostGpuCapability.metalAvailable {
                        Label(
                            report.emulatorVulkan.vulkanLoaderAvailable ? "Vulkan Compute 有効" : "Emulator 未検出",
                            systemImage: report.emulatorVulkan.vulkanLoaderAvailable ? "checkmark.seal.fill" : "exclamationmark.triangle.fill"
                        )
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(report.emulatorVulkan.vulkanLoaderAvailable ? Color.green : Color.orange)
                    } else if graphics == .software {
                        Text("ソフトウェア描画")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text("自動選択")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let report = guestGPUReport {
                    let gpu = report.hostGpuCapability
                    let vk = report.emulatorVulkan
                    HStack(spacing: 8) {
                        Label(
                            gpu.metalAvailable
                                ? "\(gpu.hostGpu) · \(gpu.gpuName)（最大 \(String(format: "%.1f", gpu.recommendedMaxWorkingSetGiB)) GiB）"
                                : "Metal 未検出",
                            systemImage: gpu.metalAvailable ? "bolt.fill" : "exclamationmark.triangle.fill"
                        )
                        .font(.caption)
                        .foregroundStyle(gpu.metalAvailable ? Color.secondary : Color.orange)
                    }

                    HStack(spacing: 12) {
                        Text("推論実行: VM 内 Ollama / ggml-vulkan（gfxstream）")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Button("再検出") {
                            refreshGuestGPUProbe(serial: running?.adbSerial)
                        }
                        .disabled(isProbingGPU)
                        .accessibilityLabel("ゲスト GPU と Vulkan ICD の状態を再検出")
                    }

                    if graphics == .host {
                        let icdLabel = vk.effectiveICD == "moltenvk"
                            ? "MoltenVK"
                            : (vk.effectiveICD == "kosmickrisp" ? "KosmicKrisp" : "Emulator 自動")
                        let fallbackSuffix = vk.fallbackApplied ? "（フォールバック）" : ""
                        Text("起動構成: -gpu host -feature Vulkan · ICD: \(icdLabel)\(fallbackSuffix)")
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    } else {
                        Text("起動構成: -gpu \(graphics.rawValue)（Vulkan 準仮想化はホスト GPU 選択時に有効）")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    if let guest = report.guestVulkan, guest.adbConnected {
                        HStack(spacing: 8) {
                            Image(systemName: guest.vulkanComputeFeature ? "checkmark.circle.fill" : "circle.dashed")
                                .foregroundStyle(guest.vulkanComputeFeature ? Color.green : Color.orange)
                                .font(.caption)
                            Text(
                                guest.vulkanComputeFeature
                                    ? "ゲスト Vulkan Compute 準備完了（\(guest.roHardwareVulkan ?? "ranchu") · \(guest.adbSerial)）"
                                    : "ゲスト Vulkan Compute 未検出（\(guest.adbSerial)）"
                            )
                            .font(.caption)
                            .foregroundStyle(guest.vulkanComputeFeature ? Color.green : Color.orange)
                        }
                        if !guest.guestAwaiPackages.isEmpty {
                            Text("検出済みゲストアプリ: \(guest.guestAwaiPackages.joined(separator: ", "))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .textSelection(.enabled)
                        }
                    }
                }

                if let gpuErr = guestGPUError {
                    Label(gpuErr, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                } else if !guestGPUStatusMessage.isEmpty {
                    Text(guestGPUStatusMessage)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 4)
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

    private func folderRow(
        _ title: String,
        path: Binding<String>,
        buttonTitle: String,
        validateAsDriveStorage: Bool
    ) -> some View {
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
                    let resolved = url.resolvingSymlinksInPath()
                    if validateAsDriveStorage {
                        do {
                            _ = try DriveStorage.validatePath(resolved, requireExistingDirectory: true)
                            path.wrappedValue = resolved.path
                            driveStorageError = nil
                        } catch {
                            driveStorageError = error.localizedDescription
                            status = error.localizedDescription
                        }
                    } else {
                        path.wrappedValue = resolved.path
                    }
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

    private func refreshDriveStorageStatus() {
        externalCandidate = DriveStorage.detectExternalCandidate()
        guard !storagePath.isEmpty else {
            driveStorageReport = nil
            driveStorageError = nil
            return
        }
        let url = URL(fileURLWithPath: storagePath, isDirectory: true)
        switch DriveStorage.inspectReadOnly(storageRoot: url, fixture: false) {
        case let .success(report):
            driveStorageReport = report
            driveStorageError = nil
        case let .failure(error):
            driveStorageReport = nil
            driveStorageError = error.localizedDescription
        }
    }

    private func applyExternalDriveCandidate(_ candidate: ExternalDriveCandidate) {
        let targetURL = URL(fileURLWithPath: candidate.recommendedStoragePath, isDirectory: true)
        do {
            let report = try DriveStorage.prepareAndVerify(
                storageRoot: targetURL,
                fixture: false,
                createIfMissing: true,
                requireExistingRoot: false
            )
            storagePath = report.storageRoot
            driveStorageReport = report
            driveStorageError = nil
            status = "Awai Drive 外付け APFS ストレージ（\(report.storageRoot)）を設定しました。"
        } catch {
            driveStorageError = error.localizedDescription
            status = error.localizedDescription
        }
    }

    private func refreshGuestGPUProbe(serial: String?) {
        gpuProbeTask?.cancel()
        let selectedGraphics = graphics
        let selectedICD = vulkanICD
        isProbingGPU = true
        gpuProbeTask = Task.detached {
            do {
                let report = try GuestGPU.probe(
                    graphics: selectedGraphics,
                    requestedICD: selectedICD,
                    serial: serial
                )
                try Task.checkCancellation()
                await MainActor.run {
                    guestGPUReport = report
                    guestGPUError = nil
                    isProbingGPU = false
                    gpuProbeTask = nil
                }
            } catch is CancellationError {
                await MainActor.run {
                    isProbingGPU = false
                    gpuProbeTask = nil
                }
            } catch {
                await MainActor.run {
                    guestGPUError = error.localizedDescription
                    isProbingGPU = false
                    gpuProbeTask = nil
                }
            }
        }
    }

    private func startGuestVulkanMonitor(for launch: RunningInstance) {
        guestMonitorTask?.cancel()
        let serial = launch.adbSerial
        let selectedGraphics = graphics
        let selectedICD = vulkanICD
        guestGPUStatusMessage = "ゲスト Vulkan 状態の準備を確認中（\(serial)）…"
        guestGPUError = nil

        guestMonitorTask = Task.detached {
            for _ in 0..<45 {
                if Task.isCancelled || !launch.process.isRunning { return }
                if GuestGPU.isADBDeviceReady(serial: serial) {
                    break
                }
                try? await Task.sleep(for: .seconds(2))
            }
            if Task.isCancelled || !launch.process.isRunning { return }

            do {
                let report = try GuestGPU.probe(
                    graphics: selectedGraphics,
                    requestedICD: selectedICD,
                    serial: serial
                )
                if Task.isCancelled { return }
                await MainActor.run {
                    guestGPUReport = report
                    guestGPUError = nil
                    if let guest = report.guestVulkan, guest.adbConnected {
                        guestGPUStatusMessage = guest.vulkanComputeFeature
                            ? "ゲスト内 Vulkan Compute を確認しました（\(serial)）。"
                            : "ゲスト接続済み（\(serial)）。Vulkan Compute は未有効です。"
                    } else {
                        guestGPUStatusMessage = ""
                    }
                }
            } catch {
                if Task.isCancelled { return }
                await MainActor.run {
                    guestGPUError = error.localizedDescription
                    guestGPUStatusMessage = ""
                }
            }
        }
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

    private func stopVM() {
        guard let running else { return }
        guestMonitorTask?.cancel()
        guestMonitorTask = nil
        running.process.terminate()
    }

    private func start() {
        do {
            let storageURL = URL(fileURLWithPath: storagePath)
            _ = try DriveStorage.validatePath(storageURL, requireExistingDirectory: true)

            let instance = Instance(image: URL(fileURLWithPath: imagePath), storage: storageURL,
                                    cpu: cpu, ramMiB: ramMiB, diskGiB: diskGiB, gpu: graphics,
                                    vulkanICD: vulkanICD)
            let launch = try instance.start()
            running = launch
            logURL = launch.logURL
            refreshDriveStorageStatus()
            status = "Emulator を起動しました（\(graphics.title)）。初回設定は Awai OS のウインドウで行います。"
            startGuestVulkanMonitor(for: launch)
        } catch {
            status = error.localizedDescription
        }
    }
}
