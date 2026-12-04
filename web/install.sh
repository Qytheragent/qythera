#!/bin/sh
# Qythera installer for macOS and Linux:  curl -fsSL __BASE__/install.sh | sh
# Installs the `qythera` agent to ~/.local/bin and the wallet (Qythera.html) to ~/Qythera
# (not a hidden folder: Snap browsers can't open those). Nothing runs as root.
set -eu

BASE="${QYTHERA_BASE:-__BASE__}"
DIR="${QYTHERA_DIR:-$HOME/Qythera}"
BIN="$HOME/.local/bin"
PKG=qythera-linux.tar.gz # macOS gets the same Qythera.html; the .dmg is for installing by hand

case "$(uname -s)" in
  Darwin) OS=mac; AOS=macos ;;
  Linux) OS=linux; AOS=linux ;;
  *) echo "Qythera: this installer is for macOS and Linux. On Windows, run in PowerShell: irm $BASE/install.ps1 | iex" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=x64 ;;
  *) echo "Qythera: there is no build for this processor ($(uname -m)). Supported: x64 and arm64." >&2; exit 1 ;;
esac
AGENT="qythera-agent-$AOS-$ARCH"
for c in curl tar; do
  command -v "$c" >/dev/null 2>&1 || { echo "Qythera: '$c' is required." >&2; exit 1; }
done

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
echo "Downloading Qythera from $BASE"
curl -fsSL "$BASE/release/SHA256SUMS" -o "$TMP/SHA256SUMS"
curl -fsSL "$BASE/release/$PKG" -o "$TMP/$PKG"
echo "Downloading the agent ($AGENT)"
curl -fL --progress-bar "$BASE/release/$AGENT" -o "$TMP/$AGENT"

check() {
  want=$(grep " $1\$" "$TMP/SHA256SUMS" | cut -d' ' -f1)
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$TMP/$1" | cut -d' ' -f1)
  else got=$(shasum -a 256 "$TMP/$1" | cut -d' ' -f1); fi
  if [ -z "$want" ] || [ "$want" != "$got" ]; then
    echo "Qythera: $1 doesn't match its checksum. Nothing was installed." >&2; exit 1
  fi
}
check "$PKG"
check "$AGENT"

tar xzf "$TMP/$PKG" -C "$TMP"
mkdir -p "$DIR" "$BIN"
cp "$TMP/Qythera/Qythera.html" "$DIR/Qythera.html"
cp "$TMP/$AGENT" "$BIN/qythera.new" && chmod +x "$BIN/qythera.new" && mv -f "$BIN/qythera.new" "$BIN/qythera"

if [ "$OS" = linux ]; then
  mkdir -p "$HOME/.local/share/applications"
  printf '[Desktop Entry]\nType=Application\nName=Qythera\nComment=Post-quantum vault wallet (testnet)\nExec="%s" wallet\nTerminal=false\nCategories=Finance;\n' "$BIN/qythera" > "$HOME/.local/share/applications/qythera.desktop"
fi

echo "Qythera installed: $BIN/qythera (agent) and $DIR/Qythera.html (wallet)"
case ":$PATH:" in
  *":$BIN:"*) echo "Type: qythera   (the wallet: qythera wallet)" ;;
  *)
    # macOS (and some Linux setups) don't put ~/.local/bin on PATH; add it for the user's shell, once.
    case "$(basename "${SHELL:-sh}")" in
      zsh) RC="$HOME/.zshrc" ;;
      bash) if [ "$OS" = mac ]; then RC="$HOME/.bash_profile"; else RC="$HOME/.bashrc"; fi ;;
      *) RC="" ;;
    esac
    if [ -n "$RC" ]; then
      grep -qs '# Qythera' "$RC" || printf '\n# Qythera\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$RC"
      echo "Open a new terminal window and type: qythera   (in this one: $BIN/qythera)"
    else
      echo "Type: $BIN/qythera"
    fi ;;
esac
[ "$OS" = mac ] && [ "$ARCH" = arm64 ] && echo "Apple silicon: not yet tested on a real M-series Mac. If it doesn't start, tell us what it printed."
echo "Without a key, NVIDIA and Anthropic run on Qythera's shared key (limited per day); add your own with /key in the agent. The wallet runs on testnet, or in an unaudited mainnet beta capped at 0.05 ETH."
