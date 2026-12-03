import AppKit
import SwiftUI

struct LauncherView: View {
    @AppStorage("imagePath") private var imagePath = ""
    @AppStorage("storagePath") private var storagePath = ""
    @AppStorage("cpu") private var cpu = 4
    @AppStorage("ramMiB") private var ramMiB = 3584
    @AppStorage("diskGiB") private var diskGiB = 8
    @AppStorage("graphics") private var graphics = Graphics.software
    @State private var running: RunningInstance?
    @State private var status = ""
    @State private var logURL: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Awai OS").font(.largeTitle.bold())
            Form {
                folderRow("ARM64 イメージ", path: $imagePath)
                folderRow("VM の保存先", path: $storagePath)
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
                    .disabled(running != nil || imagePath.isEmpty || storagePath.isEmpty || UIPolicy.bundled == nil)
            }
        }
        .padding(26)
        .frame(width: 586)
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

    private var availableDiskGiB: Int? {
        guard !storagePath.isEmpty,
              let space = try? URL(fileURLWithPath: storagePath)
                  .resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity else { return nil }
        return space / 1_073_741_824
    }

    private func folderRow(_ title: String, path: Binding<String>) -> some View {
        LabeledContent(title) {
            Text(path.wrappedValue.isEmpty ? "未選択" : path.wrappedValue)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(path.wrappedValue)
            Button("選択…") {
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
