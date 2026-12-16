#!/usr/bin/env bash
# Create and trust a persistent local macOS code-signing certificate ("Orrery Local Dev")
# in the user's login keychain so `scripts/build-standalone.sh` signs /Applications/Orrery.app
# with a stable certificate identity instead of ad-hoc (`-`).
#
# Why this matters:
# Ad-hoc signatures generate a brand-new CDHash on every rebuild, causing macOS TCC
# (Accessibility, Screen Recording, Input Monitoring) to reject the rebuilt binary with
# `Failed to match existing code requirement` — even when the toggle looks ON in System Settings.
# With a persistent certificate, macOS binds TCC grants to the certificate hash + bundle ID,
# so permissions survive rebuilds permanently.
set -euo pipefail

CERT_NAME="${ORRERY_SIGN_IDENTITY:-Orrery Local Dev}"
KEYCHAIN="${HOME}/Library/Keychains/login.keychain-db"

if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$CERT_NAME\""; then
  echo "[setup-dev-cert] Valid code-signing identity already exists: \"$CERT_NAME\""
  security find-identity -v -p codesigning "$KEYCHAIN" | grep -F "\"$CERT_NAME\""
  exit 0
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orrery-dev-cert.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

CNF_FILE="$TMP_DIR/cert.cnf"
KEY_FILE="$TMP_DIR/key.pem"
CERT_FILE="$TMP_DIR/cert.pem"
P12_FILE="$TMP_DIR/identity.p12"
P12_PASS="orrery-local-dev-temp-pass"

cat > "$CNF_FILE" <<EOF
[req]
distinguished_name = req_distinguished_name
x509_extensions = v3_codesign
prompt = no

[req_distinguished_name]
CN = ${CERT_NAME}

[v3_codesign]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

# Use macOS built-in /usr/bin/openssl (LibreSSL) when available so PKCS#12 uses
# macOS `security import`-compatible encryption without OpenSSL 3 `-legacy` issues.
OPENSSL_BIN="/usr/bin/openssl"
if [[ ! -x "$OPENSSL_BIN" ]]; then
  OPENSSL_BIN="$(command -v openssl)"
fi

echo "[setup-dev-cert] Generating 10-year local code-signing certificate: \"$CERT_NAME\"..."
"$OPENSSL_BIN" req -x509 -newkey rsa:2048 -sha256 -nodes \
  -keyout "$KEY_FILE" \
  -out "$CERT_FILE" \
  -days 3650 \
  -config "$CNF_FILE" \
  -extensions v3_codesign >/dev/null 2>&1

if "$OPENSSL_BIN" version 2>/dev/null | grep -q "^OpenSSL 3"; then
  "$OPENSSL_BIN" pkcs12 -export -legacy \
    -inkey "$KEY_FILE" \
    -in "$CERT_FILE" \
    -out "$P12_FILE" \
    -passout "pass:${P12_PASS}"
else
  "$OPENSSL_BIN" pkcs12 -export \
    -inkey "$KEY_FILE" \
    -in "$CERT_FILE" \
    -out "$P12_FILE" \
    -passout "pass:${P12_PASS}"
fi

echo "[setup-dev-cert] Importing identity into login keychain ($KEYCHAIN)..."
security import "$P12_FILE" \
  -k "$KEYCHAIN" \
  -P "$P12_PASS" \
  -T /usr/bin/codesign \
  -T /usr/bin/security >/dev/null

echo "[setup-dev-cert] Marking certificate as trusted for Code Signing (macOS will ask for password / Touch ID once)..."
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$CERT_FILE"

echo "[setup-dev-cert] Verifying available code-signing identities:"
if security find-identity -v -p codesigning "$KEYCHAIN" | grep -Fq "\"$CERT_NAME\""; then
  security find-identity -v -p codesigning "$KEYCHAIN" | grep -F "\"$CERT_NAME\""
  echo ""
  echo "[setup-dev-cert] Done! Next step:"
  echo "  1. Run ./scripts/build-standalone.sh to sign /Applications/Orrery.app with \"$CERT_NAME\"."
  echo "  2. Grant Accessibility / Screen Recording once (it will now persist across all future rebuilds)."
else
  echo "[setup-dev-cert] WARNING: Certificate imported, but not yet listed as valid by security find-identity." >&2
  echo "  Open Keychain Access -> login -> \"$CERT_NAME\" -> Trust -> Code Signing -> Always Trust." >&2
  exit 1
fi
