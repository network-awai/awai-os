/**
 * Values of the owner-approved test credentials (AWAI-5086).
 *
 * The repository holds the reference (`<deviceId>.<kind>`) only. The value is in the login keychain of the controller
 * Mac and is read at the moment it is sent. Nothing here returns, logs or throws a value inside a message: a missing
 * entry, a locked keychain and a malformed value all read as "no value", and the caller sends nothing.
 *
 * Create or replace an entry (the command asks for the value, so it is in no argument list and no shell history):
 *   security add-generic-password -U -s awai-test-unit-credential -a <credentialRef> -T /usr/bin/security -w
 */
import { execFileSync } from "node:child_process";

export const TEST_CREDENTIAL_SERVICE = "awai-test-unit-credential";
const REF = /^[a-z0-9][a-z0-9-]{0,60}\.test-pin$/;
const PIN = /^[0-9]{4,16}$/;

export type SecretRead = (command: string, args: string[]) => string;
const readSecret: SecretRead = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });

export function testCredentialValue(credentialRef: string, read: SecretRead = readSecret): string | undefined {
  if (!REF.test(credentialRef)) return undefined;
  try {
    const value = read("/usr/bin/security", ["find-generic-password", "-s", TEST_CREDENTIAL_SERVICE, "-a", credentialRef, "-w"]).replace(/\r?\n$/, "");
    return PIN.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
