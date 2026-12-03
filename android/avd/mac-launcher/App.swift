import AppKit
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

}

struct AwaiVMApp: App {
    var body: some Scene {
        Window("Awai VM", id: "manager") {
            LauncherView()
        }
        .windowResizability(.contentSize)
    }
}
