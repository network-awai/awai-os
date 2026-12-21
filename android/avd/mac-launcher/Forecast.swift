import SwiftUI

struct Forecast {
    let cpu: Int
    let memoryMiB: Int
    let diskGiB: Int

    func netJPY(hours: Int) -> Double {
        let cpuRate = 2.0
        let memoryRate = 0.25
        let diskRate = 0.01
        let availability = 0.5
        let utilization = 0.3
        let fee = 0.15
        let electricity = 35.0
        let idleWatts = 5.0
        let additionalLoadWatts = 20.0
        let gross = (Double(cpu) * cpuRate + Double(memoryMiB) / 1024 * memoryRate
                     + Double(diskGiB) * diskRate) * availability * utilization
        let energy = (idleWatts + utilization * additionalLoadWatts) * availability / 1000 * electricity
        return (gross * (1 - fee) - energy) * Double(hours)
    }
}

struct ForecastView: View {
    let forecast: Forecast

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("提供した場合の手取り予測").font(.headline)
            Text("試算用単価・提供時間 50%・ジョブ稼働率 30%")
                .font(.caption).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                period("1時間", 1)
                period("1日", 24)
                period("30日", 720)
            }
            Text("GPU 計算・上り通信は提供能力の確認待ちです。起動操作で資源提供は始まりません。")
                .font(.caption).foregroundStyle(.secondary)
            Link("試算の条件を確認", destination: URL(string: "https://awai.network/network/os/vm/#forecast")!)
                .font(.caption)
        }
    }

    private func period(_ label: String, _ hours: Int) -> some View {
        let net = forecast.netJPY(hours: hours)
        let tone = UIPolicy.bundled?.incomeTone(net)
        return VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            Text(net.formatted(.currency(code: "JPY").precision(.fractionLength(2))))
                .font(.title3.bold()).monospacedDigit()
            if let tone { Text(tone.label).font(.caption.weight(.semibold)).foregroundStyle(tone.tint) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }
}
