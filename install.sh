#!/bin/sh
# Install link2ctl for the current user.
#   ./install.sh            copy the GNOME extension, link the CLI tools into ~/.local/bin
#   ./install.sh --link     link the extension too (for development)
#   ./install.sh --uninstall
set -eu

here=$(cd "$(dirname "$0")" && pwd)
uuid=link2ctl@oleksandr-antonenko.github.io
bin=${XDG_BIN_HOME:-$HOME/.local/bin}
ext=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid

if [ "${1:-}" = "--uninstall" ]; then
    gnome-extensions disable "$uuid" 2>/dev/null || true
    rm -rf "$ext"
    rm -f "$bin/link2ctl" "$bin/link2-preview"
    echo "Removed. Settings are kept in ${XDG_CONFIG_HOME:-$HOME/.config}/link2ctl"
    exit 0
fi

missing=
command -v python3 >/dev/null || missing="$missing python3"
command -v v4l2-ctl >/dev/null || missing="$missing v4l2-ctl(v4l-utils)"
if command -v gst-inspect-1.0 >/dev/null; then
    gst-inspect-1.0 jpegdec >/dev/null 2>&1 || missing="$missing gst-plugins-good"
else
    missing="$missing gstreamer"
fi
python3 -c 'import gi; gi.require_version("Gtk", "4.0"); gi.require_version("Gst", "1.0")' 2>/dev/null ||
    missing="$missing python-gobject+gtk4"
[ -n "$missing" ] && echo "Missing dependencies:$missing (the preview window needs GStreamer and GTK 4)"

mkdir -p "$bin" "$(dirname "$ext")"
ln -sf "$here/link2ctl" "$bin/link2ctl"
ln -sf "$here/link2-preview" "$bin/link2-preview"

rm -rf "$ext"
if [ "${1:-}" = "--link" ]; then
    ln -s "$here/extension/$uuid" "$ext"
else
    cp -r "$here/extension/$uuid" "$ext"
fi

echo "Installed. On Wayland log out and back in once, then run:"
echo "  gnome-extensions enable $uuid"
