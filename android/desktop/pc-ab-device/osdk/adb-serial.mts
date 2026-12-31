// What an adb serial names, and what of it a result or record may carry (device-ops-ontology.mts: serials only as sha256).
import { createHash } from "node:crypto";

/** Where a procedure may run. host: this machine only, no device. */
export const TARGET_CLASSES = ["host", "emulator", "local-vm", "device"] as const;
export type TargetClass = (typeof TARGET_CLASSES)[number];

const EMULATOR = /^emulator-\d{4,5}$/;
const LOCAL_VM = /^(127\.0\.0\.1|localhost):\d{1,5}$/;
const HOST_PORT = /^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/;

/** The target class of an explicit adb serial. */
export function classOf(serial: string): TargetClass {
  if (EMULATOR.test(serial)) return "emulator";
  if (LOCAL_VM.test(serial)) return "local-vm";
  return "device";
}

/** A hardware serial becomes its sha256. VM serials and network endpoints name no hardware and stay readable. */
export const recordedSerial = (serial: string): string =>
  classOf(serial) !== "device" || HOST_PORT.test(serial) ? serial : `sha256:${createHash("sha256").update(serial).digest("hex")}`;
