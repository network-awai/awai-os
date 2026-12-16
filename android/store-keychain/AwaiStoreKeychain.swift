// Store trust keys in the 21mbp host keychain (codex:awai-pkg-wamei, ADR-0093, owner decision 2026-12-17).
//
// The Store verifies its key list, catalog and latest pointer with SHA256withRSA (RSA, at least 2048 bits;
// android/shared/src/network/awai/platform/KeyList.java). The Secure Enclave holds only P-256 keys, so these
// keys are RSA 3072 keys in the macOS login keychain, created non-extractable: the private key is generated
// inside the keychain and no command of this tool can read it back out. Only public keys (X.509
// SubjectPublicKeyInfo DER) and signatures leave it. Key IDs are the SHA-256 of that SPKI, as in the Store.
//
//   create  LABEL                       generate a new non-extractable RSA 3072 key; refuses an existing label
//   public  LABEL OUT.der               write the public key (SPKI DER) and print its SHA-256 (key ID)
//   sign    LABEL EXPECTED_ID DATA OUT.sig
//                                       sign DATA (SHA256withRSA, PKCS#1 v1.5) with the key whose ID must be
//                                       EXPECTED_ID, verify the signature with the public key, then write it
//   inspect LABEL                       print the key's custody facts as JSON (no key material)
//
// Labels are "awai-store-<role>-<yyyymmdd>" (role: root, catalog, pointer). Build once to a fixed path so
// that the keychain's access list keeps naming the same program:
//   swiftc -O -o ~/.local/libexec/awai-store-keychain android/store-keychain/AwaiStoreKeychain.swift
import CryptoKit
import Foundation
import Security

struct Failure: Error, CustomStringConvertible { let description: String }

let labelPattern = try! NSRegularExpression(pattern: "^awai-store-(root|catalog|pointer)-[0-9]{8}$")

func checkedLabel(_ label: String) throws -> String {
    let range = NSRange(label.startIndex..., in: label)
    guard labelPattern.firstMatch(in: label, range: range) != nil else {
        throw Failure(description: "label must be awai-store-<root|catalog|pointer>-<yyyymmdd>")
    }
    return label
}

func tag(_ label: String) -> Data { Data("network.awai.store.\(label)".utf8) }

func cfError(_ error: Unmanaged<CFError>?) -> String {
    guard let e = error?.takeRetainedValue() else { return "unknown" }
    return "\(CFErrorGetDomain(e) as String):\(CFErrorGetCode(e))"
}

func findPrivateKey(_ label: String) throws -> SecKey? {
    let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
        kSecAttrApplicationTag as String: tag(label),
        kSecAttrLabel as String: label,
        kSecMatchLimit as String: kSecMatchLimitAll,
        kSecReturnRef as String: true,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let keys = result as? [SecKey] else { throw Failure(description: "keychain lookup failed: \(status)") }
    guard keys.count == 1 else { throw Failure(description: "label names \(keys.count) keys; refusing") }
    return keys[0]
}

func requireKey(_ label: String) throws -> SecKey {
    guard let key = try findPrivateKey(label) else { throw Failure(description: "no key under \(label)") }
    return key
}

// RSA public keys come out of SecKeyCopyExternalRepresentation as PKCS#1 RSAPublicKey; the Store wants
// X.509 SubjectPublicKeyInfo, so wrap it: SEQUENCE { AlgorithmIdentifier rsaEncryption NULL, BIT STRING }.
func derLength(_ n: Int) -> [UInt8] {
    if n < 0x80 { return [UInt8(n)] }
    var bytes: [UInt8] = []
    var v = n
    while v > 0 { bytes.insert(UInt8(v & 0xff), at: 0); v >>= 8 }
    return [0x80 | UInt8(bytes.count)] + bytes
}

func der(_ tagByte: UInt8, _ body: [UInt8]) -> [UInt8] { [tagByte] + derLength(body.count) + body }

func spki(_ privateKey: SecKey) throws -> Data {
    guard let pub = SecKeyCopyPublicKey(privateKey) else { throw Failure(description: "no public key") }
    var error: Unmanaged<CFError>?
    guard let pkcs1 = SecKeyCopyExternalRepresentation(pub, &error) as Data? else {
        throw Failure(description: "public key export failed: \(cfError(error))")
    }
    let rsaEncryption: [UInt8] = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]
    return Data(der(0x30, rsaEncryption + der(0x03, [0x00] + [UInt8](pkcs1))))
}

func hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

func attributes(_ key: SecKey) -> [String: Any] { (SecKeyCopyAttributes(key) as? [String: Any]) ?? [:] }

/// The private key must refuse every export. Returns true only when the keychain refused it.
func exportRefused(_ key: SecKey) -> Bool {
    var error: Unmanaged<CFError>?
    let data = SecKeyCopyExternalRepresentation(key, &error)
    if data != nil { return false }
    error?.release()
    return true
}

func create(_ label: String) throws {
    if try findPrivateKey(label) != nil { throw Failure(description: "\(label) already exists; refusing to replace it") }
    let params: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
        kSecAttrKeySizeInBits as String: 3072,
        kSecAttrLabel as String: label,
        // The file-based login keychain reads the extractable flag from the top level, not from
        // kSecPrivateKeyAttrs; without it the key is created exportable (checked below either way).
        kSecAttrIsExtractable as String: false,
        kSecPrivateKeyAttrs as String: [
            kSecAttrIsPermanent as String: true,
            kSecAttrIsExtractable as String: false,
            kSecAttrIsSensitive as String: true,
            kSecAttrApplicationTag as String: tag(label),
            kSecAttrLabel as String: label,
        ] as [String: Any],
        kSecPublicKeyAttrs as String: [kSecAttrIsPermanent as String: false] as [String: Any],
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(params as CFDictionary, &error) else {
        throw Failure(description: "key generation failed: \(cfError(error))")
    }
    guard exportRefused(key) else { throw Failure(description: "the new key is exportable; refusing to use it") }
    print(hex(try spki(key)))
}

func sign(_ key: SecKey, _ data: Data) throws -> Data {
    var error: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(key, .rsaSignatureMessagePKCS1v15SHA256, data as CFData, &error) as Data? else {
        throw Failure(description: "signing failed: \(cfError(error))")
    }
    guard let pub = SecKeyCopyPublicKey(key),
          SecKeyVerifySignature(pub, .rsaSignatureMessagePKCS1v15SHA256, data as CFData, signature as CFData, nil) else {
        throw Failure(description: "the signature does not verify with the key's public key")
    }
    return signature
}

func main() throws {
    let a = CommandLine.arguments
    switch (a.count > 1 ? a[1] : "", a.count) {
    case ("create", 3):
        try create(try checkedLabel(a[2]))
    case ("public", 4):
        let der = try spki(try requireKey(try checkedLabel(a[2])))
        try der.write(to: URL(fileURLWithPath: a[3]))
        print(hex(der))
    case ("sign", 6):
        let key = try requireKey(try checkedLabel(a[2]))
        let id = hex(try spki(key))
        guard id == a[3] else { throw Failure(description: "key \(a[2]) has ID \(id), not the expected \(a[3])") }
        let data = try Data(contentsOf: URL(fileURLWithPath: a[4]))
        try sign(key, data).write(to: URL(fileURLWithPath: a[5]))
        print(id)
    case ("inspect", 3):
        let label = try checkedLabel(a[2])
        let key = try requireKey(label)
        let attrs = attributes(key)
        let facts: [String: Any] = [
            "keyRef": label,
            "store": "macos-keychain",
            "algorithm": "RSA",
            "bits": (attrs[kSecAttrKeySizeInBits as String] as? Int) ?? 0,
            "extractable": (attrs[kSecAttrIsExtractable as String] as? Bool) ?? true,
            "exportRefused": exportRefused(key),
            "publicKeySha256": hex(try spki(key)),
        ]
        let json = try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
        print(String(decoding: json, as: UTF8.self))
    default:
        throw Failure(description: "usage: create LABEL | public LABEL OUT.der | sign LABEL EXPECTED_ID DATA OUT.sig | inspect LABEL")
    }
}

do { try main() } catch {
    FileHandle.standardError.write(Data("awai-store-keychain: \(error)\n".utf8))
    exit(1)
}
