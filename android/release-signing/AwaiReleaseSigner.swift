// Awai OS release manifest signing (AWAI-3067; 1Password custody since AWAI-4304).
// The Ed25519 release key is an SSH key item that 1Password generated in the owner's vault. This tool never
// stores a key: it reads the private key from standard input, signs, and exits. Pipe it straight from
// `op read`; do not write the key to a file, an environment variable or a command argument.
//
//   op read "$AWAI_RELEASE_KEY_REF" | <signer> sign <file>     print the base64 signature over the file's bytes
//   op read "$AWAI_RELEASE_KEY_REF" | <signer> public          print the base64 raw public key of that private key
//   <signer> public-from-ssh < id.pub                          convert an "ssh-ed25519 AAAA..." line to base64 raw
//   <signer> verify <public-key-file> <file> <signature-file>   check a signature with the pinned public key
//
// The private key may be PKCS#8 PEM (the `op read` default) or unencrypted OpenSSH (`?ssh-format=openssh`).
import CryptoKit
import Foundation

struct Failure: Error { let text: String }

func pemBody(_ text: String, _ label: String) -> Data? {
    let begin = "-----BEGIN \(label)-----", end = "-----END \(label)-----"
    guard let from = text.range(of: begin), let to = text.range(of: end), from.upperBound <= to.lowerBound else { return nil }
    let body = text[from.upperBound..<to.lowerBound].filter { !$0.isWhitespace }
    return Data(base64Encoded: String(body))
}

// Length-prefixed fields of the OpenSSH wire format.
struct Reader {
    let data: Data
    var at = 0
    init(_ data: Data) { self.data = Data(data) }
    mutating func bytes(_ count: Int) throws -> Data {
        guard count >= 0, at + count <= data.count else { throw Failure(text: "Truncated key.") }
        defer { at += count }
        return data.subdata(in: at..<(at + count))
    }
    mutating func uint32() throws -> Int { try bytes(4).reduce(0) { $0 << 8 | Int($1) } }
    mutating func string() throws -> Data { try bytes(try uint32()) }
}

func seed(fromPrivateKey text: String) throws -> Data {
    if let der = pemBody(text, "PRIVATE KEY") {
        // PKCS#8 for Ed25519: a fixed 16-byte prefix followed by the 32-byte seed.
        let prefix = Data([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20])
        guard der.count == 48, der.prefix(16) == prefix else { throw Failure(text: "Not an Ed25519 PKCS#8 private key.") }
        return der.suffix(32)
    }
    if let blob = pemBody(text, "OPENSSH PRIVATE KEY") {
        let magic = Data("openssh-key-v1".utf8) + Data([0])
        guard blob.prefix(magic.count) == magic else { throw Failure(text: "Not an OpenSSH private key.") }
        var outer = Reader(blob.dropFirst(magic.count))
        guard String(decoding: try outer.string(), as: UTF8.self) == "none" else { throw Failure(text: "The OpenSSH key is encrypted.") }
        _ = try outer.string(); _ = try outer.string()
        guard try outer.uint32() == 1 else { throw Failure(text: "Expected one key.") }
        _ = try outer.string()
        var inner = Reader(try outer.string())
        guard try inner.uint32() == inner.uint32() else { throw Failure(text: "OpenSSH key check failed.") }
        guard String(decoding: try inner.string(), as: UTF8.self) == "ssh-ed25519" else { throw Failure(text: "Not an Ed25519 key.") }
        let publicKey = try inner.string(), secret = try inner.string()
        guard publicKey.count == 32, secret.count == 64, secret.suffix(32) == publicKey else { throw Failure(text: "Malformed Ed25519 key.") }
        return secret.prefix(32)
    }
    throw Failure(text: "Expected a PEM private key on standard input.")
}

func privateKeyFromStdin() throws -> Curve25519.Signing.PrivateKey {
    let text = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
    return try Curve25519.Signing.PrivateKey(rawRepresentation: try seed(fromPrivateKey: text))
}

func rawPublicKey(fromSSH line: String) throws -> Data {
    let parts = line.split(whereSeparator: { $0.isWhitespace })
    guard parts.count >= 2, parts[0] == "ssh-ed25519", let blob = Data(base64Encoded: String(parts[1])) else {
        throw Failure(text: "Expected an ssh-ed25519 public key line.")
    }
    var reader = Reader(blob)
    guard String(decoding: try reader.string(), as: UTF8.self) == "ssh-ed25519" else { throw Failure(text: "Not an Ed25519 key.") }
    let key = try reader.string()
    guard key.count == 32, reader.at == blob.count else { throw Failure(text: "Malformed Ed25519 public key.") }
    return key
}

func base64File(_ path: String) throws -> Data {
    let text = try String(contentsOfFile: path, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    guard let data = Data(base64Encoded: text) else { throw Failure(text: "\(path): expected base64.") }
    return data
}

do {
    let args = CommandLine.arguments
    switch (args.count > 1 ? args[1] : "", args.count) {
    case ("sign", 3):
        let data = try Data(contentsOf: URL(fileURLWithPath: args[2]))
        print(try privateKeyFromStdin().signature(for: data).base64EncodedString())
    case ("public", 2):
        print(try privateKeyFromStdin().publicKey.rawRepresentation.base64EncodedString())
    case ("public-from-ssh", 2):
        let line = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
        print(try rawPublicKey(fromSSH: line).base64EncodedString())
    case ("verify", 5):
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: try base64File(args[2]))
        let data = try Data(contentsOf: URL(fileURLWithPath: args[3]))
        guard key.isValidSignature(try base64File(args[4]), for: data) else { throw Failure(text: "Signature does not verify.") }
        print("signatureVerified: true")
    default:
        throw Failure(text: "usage: sign <file> | public | public-from-ssh | verify <public-key-file> <file> <signature-file>")
    }
} catch let error as Failure {
    FileHandle.standardError.write((error.text + "\n").data(using: .utf8)!)
    exit(1)
} catch {
    FileHandle.standardError.write("\(error)\n".data(using: .utf8)!)
    exit(1)
}
