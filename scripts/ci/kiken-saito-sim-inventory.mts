// AWAI-4497 Track 2B: fail-closed physical SIM handset inventory evaluation.
// Zero-.sh / Zero-.mjs — Node 24 native TypeScript.
//
// Physical SIM handset acceptance is granted only when an attached adb device is
//   1. in state "device",
//   2. not a virtual device (Cuttlefish / goldfish / ranchu / loopback or emulator serial),
//   3. reporting a loaded SIM, and
//   4. present in the owner-maintained device inventory with matching serial, ABI and image hash
//      and `physicalSim: true`.
// Anything else (including an unreadable or empty observation) fails closed with
// `requiresOwner: true`. This module never contacts a device; it evaluates recorded output.

export interface AdbDeviceLine {
  readonly serial: string;
  readonly state: string;
  readonly attrs: Readonly<Record<string, string>>;
}

export interface DeviceProps {
  readonly hardware?: string;
  readonly simState?: string;
  readonly abi?: string;
  readonly imageSha256?: string;
}

export interface InventoryRecord {
  readonly serial: string;
  readonly abi: string;
  readonly imageSha256: string;
  readonly physicalSim: boolean;
}

export interface SimInventoryInput {
  readonly adbDevicesOutput: string;
  readonly props?: Readonly<Record<string, DeviceProps>>;
  readonly inventory?: readonly InventoryRecord[];
}

export interface DeviceVerdict {
  readonly serial: string;
  readonly virtual: boolean;
  readonly accepted: boolean;
  readonly reasons: readonly string[];
}

export interface SimInventoryResult {
  readonly schemaVersion: "kiken-saito-sim-inventory/v1";
  readonly accepted: boolean;
  readonly requiresOwner: boolean;
  readonly devicesSeen: number;
  readonly physicalSimHandsetsAccepted: number;
  readonly verdicts: readonly DeviceVerdict[];
  readonly reasons: readonly string[];
}

const VIRTUAL_HARDWARE = new Set(["cutf_cvm", "goldfish", "ranchu", "vsoc"]);

export function parseAdbDevices(text: string): AdbDeviceLine[] {
  const out: AdbDeviceLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const attrs: Record<string, string> = {};
    for (const p of parts.slice(2)) {
      const idx = p.indexOf(":");
      if (idx > 0) attrs[p.slice(0, idx)] = p.slice(idx + 1);
    }
    out.push({ serial: parts[0]!, state: parts[1]!, attrs });
  }
  return out;
}

export function isVirtualDevice(dev: AdbDeviceLine, props?: DeviceProps): boolean {
  const s = dev.serial.toLowerCase();
  if (s.startsWith("127.0.0.1:") || s.startsWith("localhost:") || s.startsWith("emulator-")) return true;
  const joined = Object.values(dev.attrs).join(" ").toLowerCase();
  if (/(^|[_\s])cf_|cuttlefish|vsoc|goldfish|ranchu|sdk_gphone/.test(joined)) return true;
  if (props?.hardware && VIRTUAL_HARDWARE.has(props.hardware.toLowerCase())) return true;
  return false;
}

export function evaluatePhysicalSimInventory(input: SimInventoryInput): SimInventoryResult {
  const devices = parseAdbDevices(input.adbDevicesOutput ?? "");
  const inventory = input.inventory ?? [];
  const verdicts: DeviceVerdict[] = [];
  for (const dev of devices) {
    const props = input.props?.[dev.serial];
    const reasons: string[] = [];
    const virtual = isVirtualDevice(dev, props);
    if (dev.state !== "device") reasons.push(`adb state is '${dev.state}', not 'device'`);
    if (virtual) reasons.push("virtual device (emulated modem/SIM is not a physical SIM)");
    if ((props?.simState ?? "").toUpperCase() !== "LOADED") reasons.push("no loaded SIM reported");
    const rec = inventory.find((r) => r.serial === dev.serial);
    if (!rec) {
      reasons.push("serial not in device inventory");
    } else {
      if (!rec.physicalSim) reasons.push("inventory does not record a physical SIM");
      if (!props?.abi || props.abi !== rec.abi) reasons.push("ABI does not match inventory");
      if (!props?.imageSha256 || !/^[0-9a-f]{64}$/.test(rec.imageSha256) || props.imageSha256 !== rec.imageSha256) {
        reasons.push("image hash does not match inventory");
      }
    }
    verdicts.push({ serial: dev.serial, virtual, accepted: reasons.length === 0, reasons });
  }
  const acceptedCount = verdicts.filter((v) => v.accepted).length;
  const reasons: string[] = [];
  if (devices.length === 0) reasons.push("no adb devices observed");
  if (acceptedCount === 0) reasons.push("no inventoried physical SIM handset attached; acceptance stays owner-gated");
  return {
    schemaVersion: "kiken-saito-sim-inventory/v1",
    accepted: acceptedCount > 0,
    requiresOwner: acceptedCount === 0,
    devicesSeen: devices.length,
    physicalSimHandsetsAccepted: acceptedCount,
    verdicts,
    reasons,
  };
}
