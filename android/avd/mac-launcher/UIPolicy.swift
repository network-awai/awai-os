import SwiftUI

struct UIPolicy: Decodable {
    struct Gauge: Decodable {
        let label: String
        let unit: String
        let min: Int
        let max: Int
        let step: Int
    }

    struct Tone: Decodable {
        let label: String
        let color: String

        var tint: Color {
            guard let rgb = UInt32(color.dropFirst(), radix: 16) else { return .secondary }
            return Color(red: Double(rgb >> 16 & 255) / 255, green: Double(rgb >> 8 & 255) / 255,
                         blue: Double(rgb & 255) / 255)
        }
    }

    struct Headroom: Decodable {
        let warningAtPercent: Double
        let criticalAtPercent: Double
        let states: [String: Tone]
    }

    let schema: String
    let resources: [String: Gauge]
    let headroom: Headroom
    let earnings: [String: Tone]

    static let bundled: Self? = {
        guard let url = Bundle.main.url(forResource: "ui-policy", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let policy = try? JSONDecoder().decode(Self.self, from: data),
              policy.schema == "awai.vm.ui.v1" else { return nil }
        return policy
    }()

    func capacityTone(_ percent: Double?) -> Tone? {
        let state: String
        if let percent {
            if percent >= headroom.criticalAtPercent {
                state = "critical"
            } else if percent >= headroom.warningAtPercent {
                state = "warning"
            } else {
                state = "ok"
            }
        } else {
            state = "unknown"
        }
        return headroom.states[state]
    }

    func incomeTone(_ amount: Double) -> Tone? {
        let cents = (amount * 100).rounded()
        return earnings[cents < 0 ? "loss" : cents > 0 ? "gain" : "breakEven"]
    }
}

struct ResourceGauge: View {
    let rule: UIPolicy.Gauge
    let maximum: Int
    let capacity: Int?
    @Binding var value: Int

    var body: some View {
        let upper = max(rule.min, min(rule.max, maximum))
        let percent = capacity.flatMap { $0 > 0 ? Double(value) / Double($0) * 100 : nil }
        let tone = UIPolicy.bundled?.capacityTone(percent)
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(rule.label).font(.subheadline.weight(.medium))
                Spacer()
                Text("\(value.formatted()) \(rule.unit)").monospacedDigit()
            }
            if upper > rule.min {
                Slider(value: Binding(get: { Double(min(value, upper)) }, set: { value = Int($0) }),
                       in: Double(rule.min)...Double(upper), step: Double(rule.step)) {
                    Text(rule.label)
                }
                .labelsHidden()
                .accessibilityLabel(rule.label)
                .accessibilityValue("\(value) \(rule.unit)")
                .tint(tone?.tint ?? .accentColor)
            }
            if let tone {
                Text(percent.map { "\(Int($0.rounded()))% · \(tone.label)" } ?? tone.label)
                    .font(.caption).foregroundStyle(tone.tint)
            }
        }
    }
}
