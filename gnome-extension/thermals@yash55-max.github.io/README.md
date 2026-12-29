# Thermals GNOME Shell Extension

Adds live hardware temperature monitoring and thermal controls to the GNOME top bar (GNOME Shell 45–50), synchronized with the `thermals` terminal CLI and optional `thermals.service` background daemon.

## Features

- **Top bar indicator**: Live color-coded temperature readout (`CPU`, `GPU`, `CPU · GPU`, or hottest sensor), optional symbolic icon, and compact profile badge (`Q`/`B`/`P`).
- **Two-way sync with terminal**: Watches `~/.config/thermals/config.json` and `~/.config/thermals/daemon_state.json`. Any change made via `thermals --set-*` updates the top bar immediately, and top bar toggles invoke the exact same CLI commands.
- **Full control menu**:
  - Live list of all detected hardware sensors (CPU, GPU, NVMe, ACPI, Wi-Fi, fans, battery)
  - Quick presets: **Cooler Boost** and **Silent Mode**
  - **Platform Profile** selector (dynamically populated from hardware)
  - **Target Temp Limiter** toggle, `− / +` stepper, and quick presets (`65°`–`85°`)
  - **CPU Turbo Boost** toggle
  - **CPU Power Preference (EPP)** selector
  - **Battery Charge Limit** (`60%`, `80%`, `100%`) when supported
  - Start/stop background daemon (`thermals.service`)
  - Launch **Terminal Monitor** (`thermals --monitor`) or **Thermals App** (`thermals --gui`)
  - Send test alert (`thermals --test-alert`)

## Install

From the repository root:

```bash
bash install.sh --user --with-extension
```

Or manually:

```bash
glib-compile-schemas gnome-extension/thermals@yash55-max.github.io/schemas
ln -sfn "$(pwd)/gnome-extension/thermals@yash55-max.github.io" \
  ~/.local/share/gnome-shell/extensions/thermals@yash55-max.github.io
gnome-extensions enable thermals@yash55-max.github.io
```

On Wayland, log out and log back in once so GNOME Shell discovers a newly installed extension.
