#!/bin/bash
set -euo pipefail
umask 077
ulimit -c 0

if [[ $# != 6 ]]; then
    echo "usage: $0 unsigned.efi input-sha256 signer.pem signer-sha256 key.pem signed.efi" >&2
    exit 2
fi

input=$1
expected_input=$2
certificate=$3
expected_signer=$4
key=$5
output=$6
signer=${OSSLSIGNCODE:-osslsigncode}

if [[ ! $expected_input =~ ^[a-f0-9]{64}$ || ! $expected_signer =~ ^[a-f0-9]{64}$ ]]; then
    echo "expected lowercase SHA-256 digests" >&2
    exit 2
fi
if [[ -e $output || -L $output ]]; then
    echo "output already exists" >&2
    exit 1
fi

scratch=$(mktemp -d "$(dirname -- "$output")/.efi-sign.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cp -- "$input" "$scratch/unsigned.efi"
cp -- "$certificate" "$scratch/signer.pem"

actual_input=$(shasum -a 256 < "$scratch/unsigned.efi")
if [[ ${actual_input%% *} != "$expected_input" ]]; then
    echo "EFI input digest mismatch" >&2
    exit 1
fi
if ! file -b -- "$scratch/unsigned.efi" | grep -Eq '^PE32\+? executable \(EFI application\)'; then
    echo "expected a PE/COFF EFI application" >&2
    exit 1
fi
actual_signer=$(openssl x509 -in "$scratch/signer.pem" -outform DER | shasum -a 256)
if [[ ${actual_signer%% *} != "$expected_signer" ]]; then
    echo "EFI signer fingerprint mismatch" >&2
    exit 1
fi

"$signer" sign -h sha256 -certs "$scratch/signer.pem" -key "$key" \
    -in "$scratch/unsigned.efi" -out "$scratch/signed.efi"
"$signer" verify -CAfile "$scratch/signer.pem" -require-leaf-hash "sha256:$expected_signer" \
    -in "$scratch/signed.efi"

# Link the exact destination path without replacing it.
python3 -c 'import os, sys; os.link(sys.argv[1], sys.argv[2])' "$scratch/signed.efi" "$output"
shasum -a 256 -- "$output"
