# link2ctl

Control the **Insta360 Link 2** webcam on Linux from the GNOME top bar.

Insta360 ships its Link Controller app only for Windows and macOS. On Linux the camera works
as a plain UVC webcam, and its extra features sit behind vendor UVC extension-unit
controls. link2ctl reaches those controls and puts them in a top bar menu:

- **Modes:** normal, AI tracking (head / half body / full body framing), DeskView, whiteboard
- **Exposure**, **zoom** (1–4×), **pan / tilt** with 1° arrows, **white balance** (auto or 2000–10000 K)
- Every value can be typed in, or nudged with ◀ ▶
- **Live preview** window, so you can see what you are adjusting
- **Workplaces:** "home", "office" and so on. Each workplace keeps its own settings for every
  mode: position, zoom, exposure, white balance and framing. When you switch the mode, the
  camera applies that mode's settings for the current workplace. For example: DeskView aimed
  at *this* desk, normal mode framed for calls.
- The icon hides itself while the camera is unplugged

The UI is in English or Russian: it follows the session locale, or set it with `link2ctl lang ru|en|auto`.

> Not affiliated with or endorsed by Insta360. The vendor controls were reverse-engineered by
> the community, so use them at your own risk.

## Requirements

- GNOME Shell 51 (other versions are untested)
- Python 3, `v4l2-ctl` (v4l-utils)
- For the preview: GTK 4, PyGObject, GStreamer with `gst-plugins-good`
- Read/write access to the camera's `/dev/videoN` (the logged-in user normally has it)

Arch Linux: `pacman -S python-gobject gtk4 v4l-utils gst-plugins-good`

## Install

```sh
git clone https://github.com/oleksandr-antonenko/link2ctl
cd link2ctl
./install.sh
# Wayland: log out and back in once, then
gnome-extensions enable link2ctl@oleksandr-antonenko.github.io
```

`./install.sh --link` links the extension instead of copying it, which suits development.
`./install.sh --uninstall` removes everything except your settings.

Tiling users: the preview window's app id is `local.link2.preview`. Add a float rule for it if
you would rather not have it tiled.

## Command line

The extension only calls the `link2ctl` CLI. You can use the CLI on its own too, for example
from keyboard shortcuts:

```sh
link2ctl mode deskview            # normal | tracking | deskview | whiteboard
link2ctl set zoom=150 tilt=-55 brightness=60 wb=4500   # wb=auto for automatic
link2ctl move 2 -1                # relative pan/tilt in degrees
link2ctl framing half             # head | half | full (AI tracking)
link2ctl center                   # gimbal reset
link2ctl remember                 # save the current settings for this mode in this workplace
link2ctl place new Office         # new workplace (becomes active)
link2ctl place use Home           # switch the workplace, applying its settings
link2ctl state                    # JSON
link2-preview                     # the preview window
```

Settings are kept in `~/.config/link2ctl/state.json`.

## How it works

Standard controls (zoom, pan/tilt, brightness, white balance) go through V4L2. The vendor
features are UVC extension-unit controls, which the CLI sends with the `UVCIOC_CTRL_QUERY` ioctl:

| What | Unit | Selector | Data |
|---|---|---|---|
| Mode | 9 | 2 (61 bytes on this firmware) | `00 00` normal, `01 00` AI tracking, `06 10` DeskView, `04 01` whiteboard (`05 03` overhead, not in the menu) |
| Gimbal reset | 9 | 14 | `01` |
| Tracking framing | 9 | 19 | `01` head, `02` half body, `03` full body |

What we found on a Link 2 (USB id `2e1a:4c04`):

- The camera has no UVC exposure, ISO or shutter control. The exposure slider uses
  brightness, and that does change the real image luminance.
- The mode register does not read back reliably (one mode returned `06 10`, `ff 10` and
  `00 10`). link2ctl therefore remembers the mode it set and ties it to the current USB
  connection, so a replug resets it.
- DeskView only turns the picture 180°; the gimbal does not move by itself. link2ctl tilts it
  down (−55° by default) unless the workplace has saved settings for DeskView.
- Leaving a mode does not bring the gimbal back. Normal mode sends a gimbal reset.
- `pan_absolute` / `tilt_absolute` read back the last value set, not the real position. The
  gimbal needs a few seconds to get there.

Tested on Arch Linux (aarch64) with GNOME Shell 51.

## Credits

The extension-unit mode values come from
[vrwallace/Insta360-Link-1-and-2-Controller-for-Linux](https://github.com/vrwallace/Insta360-Link-1-and-2-Controller-for-Linux).

## License

GPL-3.0-or-later
