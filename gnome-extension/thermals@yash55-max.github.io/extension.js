import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const DECODER = new TextDecoder('utf-8');

const PROFILE_BADGES = {
    quiet: 'Q',
    'low-power': 'L',
    'power-saver': 'S',
    cool: 'C',
    balanced: 'B',
    'balanced-performance': 'B+',
    performance: 'P',
};

const PROFILE_SHORT_LABELS = {
    quiet: 'Quiet',
    'low-power': 'Eco',
    'power-saver': 'Eco',
    cool: 'Cool',
    balanced: 'Balanced',
    'balanced-performance': 'Bal+',
    performance: 'Perf',
};

const PROFILE_BADGE_CLASSES = [
    'thermals-badge-quiet',
    'thermals-badge-balanced',
    'thermals-badge-performance',
];

const EPP_OPTIONS = [
    {value: 'power', label: 'Pwr'},
    {value: 'balance_power', label: 'Bal−'},
    {value: 'balance_performance', label: 'Bal+'},
    {value: 'performance', label: 'Perf'},
];

const CHARGE_LIMIT_PRESETS = [60, 80, 100];
const TARGET_TEMP_PRESETS = [65, 70, 72, 75, 80, 85];
const STATUS_CLASSES = [
    'thermals-normal',
    'thermals-warm',
    'thermals-hot',
    'thermals-critical',
    'thermals-battery',
];

const STATUS_RGB = {
    normal: [0.20, 0.83, 0.60],    // emerald #34d399
    warm: [0.98, 0.75, 0.14],      // amber #fbbf24
    hot: [0.98, 0.57, 0.24],       // orange #fb923c
    critical: [0.97, 0.44, 0.44],  // red #f87171
    battery: [0.75, 0.52, 0.99],   // violet #c084fc
    idle: [0.58, 0.64, 0.72],      // slate #94a3b8
};

function runSubprocessAsync(argv, cancellable = null) {
    return new Promise((resolve, reject) => {
        try {
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, cancellable, (source, res) => {
                try {
                    const [, stdout, stderr] = source.communicate_utf8_finish(res);
                    resolve({
                        ok: source.get_successful(),
                        exitStatus: source.get_exit_status(),
                        stdout: (stdout ?? '').trim(),
                        stderr: (stderr ?? '').trim(),
                    });
                } catch (err) {
                    reject(err);
                }
            });
        } catch (err) {
            reject(err);
        }
    });
}

function readFileAsync(filePath, cancellable = null) {
    return new Promise((resolve) => {
        const file = Gio.File.new_for_path(filePath);
        file.load_contents_async(cancellable, (source, res) => {
            try {
                const [ok, contents] = source.load_contents_finish(res);
                if (!ok) {
                    resolve(null);
                    return;
                }
                resolve(DECODER.decode(contents));
            } catch {
                resolve(null);
            }
        });
    });
}

function resolveThermalsCli(customPath) {
    const trimmed = (customPath ?? '').trim();
    if (trimmed) {
        if (GLib.file_test(trimmed, GLib.FileTest.IS_EXECUTABLE))
            return trimmed;
        const foundCustom = GLib.find_program_in_path(trimmed);
        if (foundCustom)
            return foundCustom;
    }

    const fromPath = GLib.find_program_in_path('thermals');
    if (fromPath)
        return fromPath;

    const home = GLib.get_home_dir();
    const candidates = [
        GLib.build_filenamev([home, '.local', 'bin', 'thermals']),
        '/usr/local/bin/thermals',
        '/usr/bin/thermals',
    ];
    for (const candidate of candidates) {
        if (GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE))
            return candidate;
    }
    return null;
}

function launchTerminalMonitor(cliPath) {
    const terminals = [
        {bin: 'ptyxis', args: ['--']},
        {bin: 'kgx', args: ['--']},
        {bin: 'gnome-terminal', args: ['--']},
        {bin: 'kitty', args: []},
        {bin: 'alacritty', args: ['-e']},
        {bin: 'x-terminal-emulator', args: ['-e']},
    ];

    for (const term of terminals) {
        const full = GLib.find_program_in_path(term.bin);
        if (full) {
            Gio.Subprocess.new(
                [full, ...term.args, cliPath, '--monitor'],
                Gio.SubprocessFlags.NONE
            );
            return true;
        }
    }
    return false;
}

function tempStatus(tempC, critC = null, maxC = null) {
    if (tempC === null || Number.isNaN(tempC))
        return 'normal';
    if ((critC && tempC >= critC) || tempC >= 85)
        return 'critical';
    if ((maxC && tempC >= maxC) || tempC >= 75)
        return 'hot';
    if (tempC >= 65)
        return 'warm';
    return 'normal';
}

function statusClass(status) {
    switch (status) {
    case 'critical':
        return 'thermals-critical';
    case 'hot':
        return 'thermals-hot';
    case 'warm':
        return 'thermals-warm';
    case 'battery':
        return 'thermals-battery';
    default:
        return 'thermals-normal';
    }
}

function profileBadgeClass(profile) {
    if (['quiet', 'low-power', 'power-saver', 'cool'].includes(profile))
        return 'thermals-badge-quiet';
    if (['performance', 'balanced-performance'].includes(profile))
        return 'thermals-badge-performance';
    return 'thermals-badge-balanced';
}

function profileSegmentClass(profile) {
    if (['quiet', 'low-power', 'power-saver', 'cool'].includes(profile))
        return 'thermals-seg-quiet';
    if (['performance', 'balanced-performance'].includes(profile))
        return 'thermals-seg-performance';
    return 'thermals-seg-balanced';
}

function formatTemp(tempC, unit) {
    if (tempC === null || tempC === undefined || Number.isNaN(tempC))
        return '—';
    if (unit === 'fahrenheit')
        return `${((tempC * 9) / 5 + 32).toFixed(0)}°F`;
    return `${tempC.toFixed(0)}°C`;
}

function formatGaugeTemp(tempC, unit) {
    if (tempC === null || tempC === undefined || Number.isNaN(tempC))
        return '—';
    if (unit === 'fahrenheit')
        return `${Math.round((tempC * 9) / 5 + 32)}°`;
    return `${tempC >= 100 ? Math.round(tempC) : tempC.toFixed(1)}°`;
}

function setStatusStyle(actor, cls) {
    for (const c of STATUS_CLASSES)
        actor.remove_style_class_name(c);
    if (cls)
        actor.add_style_class_name(cls);
}

function makeIconTextButton(iconName, labelText, styleClass, contentClass) {
    const btn = new St.Button({
        style_class: styleClass,
        x_expand: true,
        can_focus: true,
        reactive: true,
        track_hover: true,
    });
    const content = new St.BoxLayout({
        style_class: contentClass,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    content.add_child(new St.Icon({
        icon_name: iconName,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    content.add_child(new St.Label({
        text: labelText,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    btn.set_child(content);
    btn._contentLabel = content.get_last_child();
    btn._contentIcon = content.get_first_child();
    return btn;
}

/**
 * Select primary dashboard gauges so the horizontal strip stays balanced and compact.
 */
function pickClusterSensors(sensors) {
    const picks = [];
    const byCat = {
        cpu: [],
        gpu: [],
        storage: [],
        motherboard: [],
        network: [],
        fan: [],
        battery: [],
    };
    for (const s of sensors) {
        if (byCat[s.category])
            byCat[s.category].push(s);
    }

    const pickOne = (list, preferredWords) => {
        if (!list.length)
            return null;
        for (const word of preferredWords) {
            const match = list.find(s => (s.sensor_name ?? '').toLowerCase().includes(word));
            if (match)
                return match;
        }
        return list[0];
    };

    const cpu = pickOne(byCat.cpu, ['tctl', 'tdie', 'package']);
    if (cpu)
        picks.push({sensor: cpu, title: 'CPU', sub: cpu.sensor_name || 'Core'});

    const gpu = pickOne(byCat.gpu, ['edge', 'core', 'junction']);
    if (gpu)
        picks.push({sensor: gpu, title: 'GPU', sub: gpu.sensor_name || 'Edge'});

    const ssd = pickOne(byCat.storage, ['composite']);
    if (ssd)
        picks.push({sensor: ssd, title: 'SSD', sub: 'NVMe'});

    const acpi = pickOne(byCat.motherboard, ['acpi', 'ambient']);
    if (acpi)
        picks.push({sensor: acpi, title: 'ACPI', sub: 'System'});

    const net = pickOne(byCat.network, ['radio', 'wifi']);
    if (net)
        picks.push({sensor: net, title: 'WI-FI', sub: 'Radio'});

    const fan = pickOne(byCat.fan, ['fan']);
    if (fan)
        picks.push({sensor: fan, title: 'FAN', sub: fan.sensor_name || 'RPM'});

    const bat = pickOne(byCat.battery, ['battery']);
    if (bat)
        picks.push({sensor: bat, title: 'BATT', sub: 'Charge'});

    return picks.slice(0, 6);
}

/* ── Cairo Arc Gauge (Automotive Instrument Dial) ───────────────────────── */

const ArcGauge = GObject.registerClass(
class ArcGauge extends St.DrawingArea {
    _init() {
        super._init({
            style_class: 'thermals-gauge-area',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fraction = 0;
        this._rgb = STATUS_RGB.normal;
        this.connect('style-changed', () => this.queue_repaint());
    }

    setState(fraction, rgb) {
        const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
        this._fraction = clamped;
        this._rgb = rgb ?? STATUS_RGB.normal;
        this.queue_repaint();
    }

    vfunc_repaint() {
        if (!this.get_parent())
            return;
        const [width, height] = this.get_surface_size();
        if (width <= 0 || height <= 0)
            return;

        const cr = this.get_context();
        try {
            const cx = width / 2;
            const cy = height * 0.60;
            const radius = Math.min(width * 0.40, height * 0.48);
            const lineW = 5.5;

            // 240° sweep: 150° → 390° (like a car tachometer/climate dial)
            const startAngle = (150 * Math.PI) / 180;
            const sweep = (240 * Math.PI) / 180;
            const endAngle = startAngle + sweep;
            const valAngle = startAngle + sweep * this._fraction;

            cr.setLineCap(Cairo.LineCap.ROUND);

            // Background track
            cr.setSourceRGBA(1, 1, 1, 0.11);
            cr.setLineWidth(lineW);
            cr.arc(cx, cy, radius, startAngle, endAngle);
            cr.stroke();

            // Active arc
            if (this._fraction > 0.01) {
                const [r, g, b] = this._rgb;

                // Soft outer glow
                cr.setSourceRGBA(r, g, b, 0.22);
                cr.setLineWidth(lineW + 4);
                cr.arc(cx, cy, radius, startAngle, valAngle);
                cr.stroke();

                // Crisp foreground arc
                cr.setSourceRGBA(r, g, b, 0.96);
                cr.setLineWidth(lineW);
                cr.arc(cx, cy, radius, startAngle, valAngle);
                cr.stroke();

                // Tip indicator dot
                const tx = cx + Math.cos(valAngle) * radius;
                const ty = cy + Math.sin(valAngle) * radius;
                cr.setSourceRGBA(1, 1, 1, 0.95);
                cr.arc(tx, ty, 2.2, 0, Math.PI * 2);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    }
});

/* ── Main Panel Indicator & Horizontal Cockpit ──────────────────────────── */

const ThermalsIndicator = GObject.registerClass(
class ThermalsIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Thermals', false);

        this._ext = extension;
        this._settings = extension.getSettings();
        this._cancellable = new Gio.Cancellable();
        this._destroyed = false;
        this._pollSourceId = 0;
        this._configDebounceId = 0;
        this._feedbackSourceId = 0;
        this._polling = false;
        this._busyAction = false;

        this._snapshot = null;
        this._daemonState = null;
        this._daemonActive = false;
        this._targetTempEnabled = false;
        this._targetTempLocal = 72;
        this._cpuBoostEnabled = true;

        this._gaugeCards = new Map();
        this._renderedGaugeKey = '';
        this._profileButtons = new Map();
        this._renderedProfilesKey = '';
        this._eppButtons = new Map();
        this._chargeButtons = new Map();
        this._presetButtons = new Map();

        this._settingsChangedIds = [];
        this._configMonitor = null;
        this._configMonitorId = 0;
        this._menuOpenChangedId = 0;

        this._configDir = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'thermals']);
        this._daemonStatePath = GLib.build_filenamev([this._configDir, 'daemon_state.json']);

        this._buildPanelButton();
        this._buildCockpitMenu();
        this._connectSignals();
        this._setupConfigWatcher();
        this._schedulePoll();
        this._refreshNow();
    }

    _buildPanelButton() {
        this._panelBox = new St.BoxLayout({
            style_class: 'panel-status-menu-box thermals-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconPath = GLib.build_filenamev([this._ext.path, 'icons', 'thermals-symbolic.svg']);
        this._panelIcon = new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'system-status-icon thermals-panel-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._panelLabel = new St.Label({
            text: '--°C',
            style_class: 'thermals-panel-label',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._profileBadge = new St.Label({
            text: '',
            style_class: 'thermals-profile-badge',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._panelBox.add_child(this._panelIcon);
        this._panelBox.add_child(this._panelLabel);
        this._panelBox.add_child(this._profileBadge);
        this.add_child(this._panelBox);

        this._syncPanelVisibility();
    }

    _syncPanelVisibility() {
        this._panelIcon.visible = this._settings.get_boolean('show-icon');
        if (!this._settings.get_boolean('show-profile-badge'))
            this._profileBadge.visible = false;
    }

    _buildCockpitMenu() {
        const rootItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'thermals-menu-item',
        });

        const cockpit = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'thermals-cockpit',
        });

        /* 1. Header Bar */
        const headerRow = new St.BoxLayout({
            style_class: 'thermals-header-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const brandBox = new St.BoxLayout({
            style_class: 'thermals-brand-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconPath = GLib.build_filenamev([this._ext.path, 'icons', 'thermals-symbolic.svg']);
        brandBox.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'thermals-brand-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const brandLabel = new St.Label({
            text: 'THERMALS',
            style_class: 'thermals-brand-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        brandLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        brandBox.add_child(brandLabel);
        brandBox.add_child(new St.Label({
            text: '•',
            style_class: 'thermals-host-sep',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._hostLabel = new St.Label({
            text: 'Loading sensors…',
            style_class: 'thermals-host-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        brandBox.add_child(this._hostLabel);

        this._daemonPill = new St.Button({
            label: '○ DAEMON OFF',
            style_class: 'thermals-daemon-pill',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        this._daemonPill.connect('clicked', () => this._toggleDaemonService());

        this._refreshBtn = new St.Button({
            child: new St.Icon({icon_name: 'view-refresh-symbolic'}),
            style_class: 'thermals-icon-btn',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            reactive: true,
            track_hover: true,
            accessible_name: 'Refresh telemetry',
        });
        this._refreshBtn.connect('clicked', () => {
            this._showBanner('Refreshing telemetry…', false);
            this._refreshNow();
        });

        const prefsBtn = new St.Button({
            child: new St.Icon({icon_name: 'preferences-system-symbolic'}),
            style_class: 'thermals-icon-btn',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            reactive: true,
            track_hover: true,
            accessible_name: 'Extension preferences',
        });
        prefsBtn.connect('clicked', () => {
            this.menu.close();
            this._ext.openPreferences();
        });

        headerRow.add_child(brandBox);
        headerRow.add_child(this._daemonPill);
        headerRow.add_child(this._refreshBtn);
        headerRow.add_child(prefsBtn);
        cockpit.add_child(headerRow);

        /* 2. Horizontal Gauge Cluster */
        this._gaugeStrip = new St.BoxLayout({
            style_class: 'thermals-gauge-strip',
            x_expand: true,
        });
        cockpit.add_child(this._gaugeStrip);

        /* 3. Horizontal 3-Column Control Deck */
        const deck = new St.BoxLayout({
            style_class: 'thermals-deck',
            x_expand: true,
        });

        // Column 1: Drive Mode Card
        const driveCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'thermals-card',
            x_expand: true,
        });
        const driveHead = new St.BoxLayout({style_class: 'thermals-card-head'});
        driveHead.add_child(new St.Label({
            text: 'DRIVE MODE',
            style_class: 'thermals-card-label',
            x_expand: true,
        }));
        driveCard.add_child(driveHead);

        this._profileBar = new St.BoxLayout({
            style_class: 'thermals-segment-bar',
            x_expand: true,
        });
        driveCard.add_child(this._profileBar);

        const paddleRow = new St.BoxLayout({
            style_class: 'thermals-paddle-row',
            x_expand: true,
        });
        const silentBtn = makeIconTextButton(
            'weather-clear-night-symbolic',
            'Silent',
            'thermals-paddle-btn thermals-paddle-silent',
            'thermals-paddle-content'
        );
        silentBtn.connect('clicked', () => this._runCliAction(['--silent'], 'Silent mode engaged'));

        const boostBtn = makeIconTextButton(
            'weather-storm-symbolic',
            'Cooler Boost',
            'thermals-paddle-btn thermals-paddle-boost',
            'thermals-paddle-content'
        );
        boostBtn.connect('clicked', () => this._runCliAction(['--cooler-boost'], 'Cooler Boost engaged'));

        paddleRow.add_child(silentBtn);
        paddleRow.add_child(boostBtn);
        driveCard.add_child(paddleRow);

        // Column 2: Climate / Target Temp Ceiling Card
        const climateCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'thermals-card',
            x_expand: true,
        });
        const climateHead = new St.BoxLayout({style_class: 'thermals-card-head'});
        climateHead.add_child(new St.Label({
            text: 'TEMP CEILING',
            style_class: 'thermals-card-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._targetToggleBtn = new St.Button({
            label: 'OFF',
            style_class: 'thermals-toggle-pill',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        this._targetToggleBtn.connect('clicked', () => {
            if (this._targetTempEnabled)
                this._runCliAction(['--set-target-temp', 'off'], 'Target limiter disabled');
            else
                this._runCliAction(['--set-target-temp', String(this._targetTempLocal)], `Target set to ${this._targetTempLocal}°C`);
        });
        climateHead.add_child(this._targetToggleBtn);
        climateCard.add_child(climateHead);

        const climateRow = new St.BoxLayout({
            style_class: 'thermals-climate-row',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const minusBtn = new St.Button({
            label: '−',
            style_class: 'thermals-step-btn',
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        minusBtn.connect('clicked', () => this._adjustTargetTemp(-1));

        this._targetReadout = new St.Label({
            text: '72°C',
            style_class: 'thermals-climate-readout',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const plusBtn = new St.Button({
            label: '+',
            style_class: 'thermals-step-btn',
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        plusBtn.connect('clicked', () => this._adjustTargetTemp(1));

        climateRow.add_child(minusBtn);
        climateRow.add_child(this._targetReadout);
        climateRow.add_child(plusBtn);
        climateCard.add_child(climateRow);

        const presetRow = new St.BoxLayout({
            style_class: 'thermals-preset-row',
            x_expand: true,
        });
        for (const temp of TARGET_TEMP_PRESETS) {
            const chip = new St.Button({
                label: `${temp}°`,
                style_class: 'thermals-preset-chip',
                x_expand: true,
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            chip.connect('clicked', () => {
                this._targetTempLocal = temp;
                this._runCliAction(['--set-target-temp', String(temp)], `Target ceiling set to ${temp}°C`);
            });
            this._presetButtons.set(temp, chip);
            presetRow.add_child(chip);
        }
        climateCard.add_child(presetRow);

        // Column 3: Powertrain & Battery Card
        const powerCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'thermals-card',
            x_expand: true,
        });

        this._boostRow = new St.BoxLayout({style_class: 'thermals-card-head'});
        this._boostRow.add_child(new St.Label({
            text: 'TURBO BOOST',
            style_class: 'thermals-card-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._boostToggleBtn = new St.Button({
            label: 'ON',
            style_class: 'thermals-toggle-pill thermals-toggle-on',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        this._boostToggleBtn.connect('clicked', () => {
            const next = !this._cpuBoostEnabled;
            this._runCliAction(['--set-boost', next ? 'on' : 'off'], `Turbo Boost ${next ? 'enabled' : 'disabled'}`);
        });
        this._boostRow.add_child(this._boostToggleBtn);
        powerCard.add_child(this._boostRow);

        this._eppSection = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'thermals-epp-section',
        });
        this._eppBar = new St.BoxLayout({
            style_class: 'thermals-segment-bar',
            x_expand: true,
        });
        for (const opt of EPP_OPTIONS) {
            const btn = new St.Button({
                label: opt.label,
                style_class: 'thermals-seg-btn thermals-seg-compact',
                x_expand: true,
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            btn.connect('clicked', () => this._runCliAction(['--set-epp', opt.value], `CPU EPP: ${opt.value}`));
            this._eppButtons.set(opt.value, btn);
            this._eppBar.add_child(btn);
        }
        this._eppSection.add_child(this._eppBar);
        powerCard.add_child(this._eppSection);

        this._chargeSection = new St.BoxLayout({
            style_class: 'thermals-card-head',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const capLabel = new St.Label({
            text: 'BATT CAP',
            style_class: 'thermals-sub-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        capLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._chargeSection.add_child(capLabel);
        const chargeBar = new St.BoxLayout({
            style_class: 'thermals-segment-bar',
            x_expand: true,
        });
        for (const pct of CHARGE_LIMIT_PRESETS) {
            const btn = new St.Button({
                label: `${pct}%`,
                style_class: 'thermals-seg-btn thermals-seg-compact',
                x_expand: true,
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            btn.connect('clicked', () => this._runCliAction(['--set-charge-limit', String(pct)], `Battery cap: ${pct}%`));
            this._chargeButtons.set(pct, btn);
            chargeBar.add_child(btn);
        }
        this._chargeSection.add_child(chargeBar);
        this._chargeSection.visible = false;
        powerCard.add_child(this._chargeSection);

        deck.add_child(driveCard);
        deck.add_child(climateCard);
        deck.add_child(powerCard);
        cockpit.add_child(deck);

        /* 4. Status / Feedback Banner (collapsed unless active) */
        this._bannerLabel = new St.Label({
            text: '',
            style_class: 'thermals-banner',
            x_expand: true,
            visible: false,
        });
        this._bannerLabel.clutter_text.line_wrap = true;
        cockpit.add_child(this._bannerLabel);

        /* 5. Bottom Horizontal Action Dock */
        const dock = new St.BoxLayout({
            style_class: 'thermals-dock',
            x_expand: true,
        });

        const termBtn = makeIconTextButton(
            'utilities-terminal-symbolic',
            'Terminal',
            'thermals-dock-btn',
            'thermals-dock-content'
        );
        termBtn.connect('clicked', () => {
            const cli = resolveThermalsCli(this._settings.get_string('cli-path'));
            if (!cli) {
                this._showBanner('thermals CLI not found. Set its path in Preferences.', true);
                return;
            }
            this.menu.close();
            if (!launchTerminalMonitor(cli))
                this._showBanner('No supported terminal emulator found.', true);
        });

        const appBtn = makeIconTextButton(
            'applications-system-symbolic',
            'Dashboard',
            'thermals-dock-btn',
            'thermals-dock-content'
        );
        appBtn.connect('clicked', () => {
            const cli = resolveThermalsCli(this._settings.get_string('cli-path'));
            if (!cli) {
                this._showBanner('thermals CLI not found. Set its path in Preferences.', true);
                return;
            }
            this.menu.close();
            try {
                Gio.Subprocess.new([cli, '--gui'], Gio.SubprocessFlags.NONE);
            } catch (err) {
                this._showBanner(`Failed to launch app: ${err.message}`, true);
            }
        });

        const alertBtn = makeIconTextButton(
            'dialog-warning-symbolic',
            'Test Alert',
            'thermals-dock-btn',
            'thermals-dock-content'
        );
        alertBtn.connect('clicked', () => this._runCliAction(['--test-alert'], 'Sent test push alert'));

        this._daemonDockBtn = makeIconTextButton(
            'system-run-symbolic',
            'Start Daemon',
            'thermals-dock-btn',
            'thermals-dock-content'
        );
        this._daemonDockBtn.connect('clicked', () => this._toggleDaemonService());

        dock.add_child(termBtn);
        dock.add_child(appBtn);
        dock.add_child(alertBtn);
        dock.add_child(this._daemonDockBtn);
        cockpit.add_child(dock);

        rootItem.add_child(cockpit);
        this.menu.addMenuItem(rootItem);
    }

    _connectSignals() {
        const keys = [
            'poll-interval',
            'panel-metric',
            'temp-unit',
            'show-icon',
            'show-profile-badge',
            'cli-path',
        ];
        for (const key of keys) {
            const id = this._settings.connect(`changed::${key}`, () => {
                if (key === 'poll-interval') {
                    this._schedulePoll();
                } else if (key === 'show-icon' || key === 'show-profile-badge') {
                    this._syncPanelVisibility();
                    if (this._snapshot)
                        this._renderSnapshot(this._snapshot);
                } else if (key === 'panel-metric' || key === 'temp-unit') {
                    if (this._snapshot)
                        this._renderSnapshot(this._snapshot);
                } else if (key === 'cli-path') {
                    this._refreshNow();
                }
            });
            this._settingsChangedIds.push(id);
        }

        this._menuOpenChangedId = this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this._refreshNow();
        });
    }

    _setupConfigWatcher() {
        try {
            const dir = Gio.File.new_for_path(this._configDir);
            if (!dir.query_exists(null))
                return;
            this._configMonitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable);
            this._configMonitorId = this._configMonitor.connect('changed', (_mon, file, _other, eventType) => {
                if (
                    eventType !== Gio.FileMonitorEvent.CHANGES_DONE_HINT &&
                    eventType !== Gio.FileMonitorEvent.CREATED &&
                    eventType !== Gio.FileMonitorEvent.DELETED
                )
                    return;

                const name = file?.get_basename() ?? '';
                if (name !== 'config.json' && name !== 'daemon_state.json')
                    return;

                if (this._configDebounceId) {
                    GLib.Source.remove(this._configDebounceId);
                    this._configDebounceId = 0;
                }
                this._configDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                    this._configDebounceId = 0;
                    if (!this._destroyed)
                        this._refreshNow();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch {
            // Polling remains active as fallback.
        }
    }

    _schedulePoll() {
        if (this._pollSourceId) {
            GLib.Source.remove(this._pollSourceId);
            this._pollSourceId = 0;
        }
        const seconds = Math.max(1, Math.min(30, this._settings.get_int('poll-interval')));
        this._pollSourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._refreshNow();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _refreshNow() {
        if (this._destroyed || this._polling)
            return;

        const cli = resolveThermalsCli(this._settings.get_string('cli-path'));
        if (!cli) {
            this._panelLabel.text = 'Thermals?';
            setStatusStyle(this._panelLabel, 'thermals-warm');
            this._showBanner('thermals CLI not found. Install it or set its path in Preferences.', true, true);
            return;
        }

        this._polling = true;
        try {
            const [res, daemonText, svcRes] = await Promise.all([
                runSubprocessAsync([cli, '--json'], this._cancellable),
                readFileAsync(this._daemonStatePath, this._cancellable),
                runSubprocessAsync(['systemctl', '--user', 'is-active', 'thermals.service'], this._cancellable)
                    .catch(() => ({ok: false, stdout: 'inactive'})),
            ]);

            if (this._destroyed)
                return;

            if (!res.ok || !res.stdout) {
                this._showBanner(res.stderr || `thermals --json exited with code ${res.exitStatus}`, true, true);
                return;
            }

            const data = JSON.parse(res.stdout);
            this._snapshot = data;
            this._daemonActive = svcRes.ok && svcRes.stdout === 'active';
            if (daemonText) {
                try {
                    this._daemonState = JSON.parse(daemonText);
                } catch {
                    this._daemonState = null;
                }
            } else {
                this._daemonState = null;
            }

            this._renderSnapshot(data);
        } catch (err) {
            if (!this._destroyed && !err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._showBanner(`Telemetry error: ${err.message}`, true, true);
        } finally {
            this._polling = false;
        }
    }

    _adjustTargetTemp(delta) {
        const next = Math.max(45, Math.min(95, this._targetTempLocal + delta));
        this._targetTempLocal = next;
        this._runCliAction(['--set-target-temp', String(next)], `Target ceiling set to ${next}°C`);
    }

    async _runCliAction(args, successText) {
        if (this._destroyed || this._busyAction)
            return;

        const cli = resolveThermalsCli(this._settings.get_string('cli-path'));
        if (!cli) {
            this._showBanner('thermals CLI not found. Set its path in Preferences.', true, true);
            return;
        }

        this._busyAction = true;
        this._showBanner('Applying…', false);
        try {
            const res = await runSubprocessAsync([cli, ...args], this._cancellable);
            if (this._destroyed)
                return;
            if (res.ok)
                this._showBanner(res.stdout || successText, false);
            else
                this._showBanner(res.stderr || res.stdout || 'Command failed', true);
        } catch (err) {
            if (!this._destroyed && !err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._showBanner(`Error: ${err.message}`, true);
        } finally {
            this._busyAction = false;
            this._refreshNow();
        }
    }

    async _toggleDaemonService() {
        const action = this._daemonActive ? 'stop' : 'start';
        this._showBanner(`${action === 'start' ? 'Starting' : 'Stopping'} thermals.service…`, false);
        try {
            const res = await runSubprocessAsync(
                ['systemctl', '--user', action, 'thermals.service'],
                this._cancellable
            );
            if (this._destroyed)
                return;
            if (res.ok)
                this._showBanner(`Background daemon ${action === 'start' ? 'started' : 'stopped'}.`, false);
            else
                this._showBanner(res.stderr || `Failed to ${action} thermals.service. Run: bash install.sh --user --with-extension`, true, true);
        } catch (err) {
            if (!this._destroyed)
                this._showBanner(`Error: ${err.message}`, true);
        }
        this._refreshNow();
    }

    _showBanner(message, isError = false, sticky = false) {
        this._bannerLabel.text = message;
        if (isError)
            this._bannerLabel.add_style_class_name('thermals-banner-error');
        else
            this._bannerLabel.remove_style_class_name('thermals-banner-error');
        this._bannerLabel.visible = Boolean(message);

        if (this._feedbackSourceId) {
            GLib.Source.remove(this._feedbackSourceId);
            this._feedbackSourceId = 0;
        }
        if (!sticky && message) {
            this._feedbackSourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                this._feedbackSourceId = 0;
                if (!this._destroyed)
                    this._bannerLabel.visible = false;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _renderSnapshot(data) {
        const unit = this._settings.get_string('temp-unit');
        const metric = this._settings.get_string('panel-metric');
        const temps = data.temperatures ?? {};
        const controls = data.controls ?? {};
        const sys = data.system ?? {};
        const sensors = Array.isArray(data.all_hardware) ? data.all_hardware : [];

        // Top Bar Readout
        const cpuT = typeof temps.cpu === 'number' ? temps.cpu : null;
        const gpuT = typeof temps.gpu === 'number' ? temps.gpu : null;
        const allTemps = Object.values(temps).filter(v => typeof v === 'number');
        const hottestT = allTemps.length ? Math.max(...allTemps) : null;

        let panelText = '—';
        let panelTempForColor = hottestT;
        if (metric === 'cpu') {
            panelText = formatTemp(cpuT ?? hottestT, unit);
            panelTempForColor = cpuT ?? hottestT;
        } else if (metric === 'gpu') {
            panelText = formatTemp(gpuT ?? hottestT, unit);
            panelTempForColor = gpuT ?? hottestT;
        } else if (metric === 'both') {
            const c = formatTemp(cpuT, unit);
            const g = formatTemp(gpuT, unit);
            panelText = gpuT !== null ? `${c} · ${g}` : c;
            panelTempForColor = Math.max(cpuT ?? 0, gpuT ?? 0) || hottestT;
        } else {
            panelText = formatTemp(hottestT, unit);
            panelTempForColor = hottestT;
        }

        this._panelLabel.text = panelText;
        setStatusStyle(this._panelLabel, statusClass(tempStatus(panelTempForColor)));

        // Top Bar Profile Badge
        const activeProfile = controls.active_profile ?? null;
        for (const c of PROFILE_BADGE_CLASSES)
            this._profileBadge.remove_style_class_name(c);
        if (this._settings.get_boolean('show-profile-badge') && activeProfile) {
            this._profileBadge.text = PROFILE_BADGES[activeProfile] ?? activeProfile[0].toUpperCase();
            this._profileBadge.add_style_class_name(profileBadgeClass(activeProfile));
            this._profileBadge.visible = true;
        } else {
            this._profileBadge.visible = false;
        }

        // Header
        const hostTitle = `${sys.vendor ?? ''} ${sys.model ?? ''}`.trim();
        this._hostLabel.text = hostTitle || sys.summary || 'Linux Hardware';

        if (this._daemonActive) {
            const stage = this._daemonState?.limiter_stage;
            this._daemonPill.label = stage !== undefined ? `● DAEMON S${stage}` : '● DAEMON ON';
            this._daemonPill.add_style_class_name('thermals-daemon-pill-on');
            this._daemonDockBtn._contentLabel.text = 'Stop Daemon';
        } else {
            this._daemonPill.label = '○ DAEMON OFF';
            this._daemonPill.remove_style_class_name('thermals-daemon-pill-on');
            this._daemonDockBtn._contentLabel.text = 'Start Daemon';
        }

        // Live daemon limiter status banner (only if no transient feedback is currently shown)
        if (!this._feedbackSourceId && this._daemonActive && this._daemonState?.limiter_status && controls.target_temp_enabled) {
            this._bannerLabel.text = this._daemonState.limiter_status;
            this._bannerLabel.remove_style_class_name('thermals-banner-error');
            this._bannerLabel.visible = true;
        } else if (!this._feedbackSourceId && !this._bannerLabel.has_style_class_name('thermals-banner-error')) {
            this._bannerLabel.visible = false;
        }

        // Horizontal Gauge Cluster
        this._renderGauges(sensors, unit);

        // Drive Mode Segmented Bar
        const profiles = Array.isArray(controls.available_profiles) ? controls.available_profiles : [];
        const profilesKey = profiles.join(',');
        if (profilesKey !== this._renderedProfilesKey) {
            this._renderedProfilesKey = profilesKey;
            this._profileBar.destroy_all_children();
            this._profileButtons.clear();
            for (const p of profiles) {
                const btn = new St.Button({
                    label: PROFILE_SHORT_LABELS[p] ?? p,
                    style_class: 'thermals-seg-btn',
                    x_expand: true,
                    can_focus: true,
                    reactive: true,
                    track_hover: true,
                });
                btn.connect('clicked', () => this._runCliAction(['--set-profile', p], `Drive mode: ${p}`));
                this._profileButtons.set(p, btn);
                this._profileBar.add_child(btn);
            }
        }
        for (const [p, btn] of this._profileButtons.entries()) {
            btn.remove_style_class_name('thermals-seg-quiet');
            btn.remove_style_class_name('thermals-seg-balanced');
            btn.remove_style_class_name('thermals-seg-performance');
            btn.remove_style_class_name('thermals-seg-active');
            if (p === activeProfile)
                btn.add_style_class_name(profileSegmentClass(p));
        }

        // Target Temp Limiter Card
        const targetEnabled = Boolean(controls.target_temp_enabled);
        const targetC = typeof controls.target_temp_c === 'number'
            ? Math.round(controls.target_temp_c)
            : 72;
        this._targetTempEnabled = targetEnabled;
        this._targetTempLocal = targetC;

        this._targetToggleBtn.label = targetEnabled ? 'ON' : 'OFF';
        if (targetEnabled) {
            this._targetToggleBtn.add_style_class_name('thermals-toggle-on');
            this._targetReadout.remove_style_class_name('thermals-climate-dim');
        } else {
            this._targetToggleBtn.remove_style_class_name('thermals-toggle-on');
            this._targetReadout.add_style_class_name('thermals-climate-dim');
        }

        this._targetReadout.text = unit === 'fahrenheit'
            ? `${Math.round((targetC * 9) / 5 + 32)}°F`
            : `${targetC}°C`;

        for (const [preset, chip] of this._presetButtons.entries()) {
            if (targetEnabled && preset === targetC)
                chip.add_style_class_name('thermals-preset-active');
            else
                chip.remove_style_class_name('thermals-preset-active');
        }

        // Turbo Boost Card
        if (typeof controls.cpu_boost === 'boolean') {
            this._boostRow.visible = true;
            this._cpuBoostEnabled = controls.cpu_boost;
            this._boostToggleBtn.label = controls.cpu_boost ? 'ON' : 'OFF';
            if (controls.cpu_boost)
                this._boostToggleBtn.add_style_class_name('thermals-toggle-on');
            else
                this._boostToggleBtn.remove_style_class_name('thermals-toggle-on');
        } else {
            this._boostRow.visible = false;
        }

        // CPU EPP Bar
        const activeEpp = controls.cpu_epp ?? null;
        this._eppSection.visible = Boolean(activeEpp);
        if (activeEpp) {
            for (const [val, btn] of this._eppButtons.entries()) {
                if (val === activeEpp)
                    btn.add_style_class_name('thermals-seg-active');
                else
                    btn.remove_style_class_name('thermals-seg-active');
            }
        }

        // Battery Charge Limit Bar
        const chargeLimit = typeof controls.battery_charge_limit === 'number'
            ? controls.battery_charge_limit
            : null;
        this._chargeSection.visible = chargeLimit !== null;
        if (chargeLimit !== null) {
            for (const [pct, btn] of this._chargeButtons.entries()) {
                if (pct === chargeLimit)
                    btn.add_style_class_name('thermals-seg-active');
                else
                    btn.remove_style_class_name('thermals-seg-active');
            }
        }
    }

    _renderGauges(sensors, unit) {
        const picks = pickClusterSensors(sensors);
        const key = picks.map(p => p.sensor.id).join('|');
        if (key !== this._renderedGaugeKey) {
            this._renderedGaugeKey = key;
            this._gaugeStrip.destroy_all_children();
            this._gaugeCards.clear();

            for (const pick of picks) {
                const card = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    style_class: 'thermals-gauge-card',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                });

                const dialBin = new St.Widget({
                    layout_manager: new Clutter.BinLayout(),
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                const arc = new ArcGauge();
                const valLabel = new St.Label({
                    text: '—',
                    style_class: 'thermals-gauge-value',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                dialBin.add_child(arc);
                dialBin.add_child(valLabel);

                const titleLabel = new St.Label({
                    text: pick.title,
                    style_class: 'thermals-gauge-title',
                    x_align: Clutter.ActorAlign.CENTER,
                });
                titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                const subLabel = new St.Label({
                    text: pick.sub,
                    style_class: 'thermals-gauge-sub',
                    x_align: Clutter.ActorAlign.CENTER,
                });

                card.add_child(dialBin);
                card.add_child(titleLabel);
                card.add_child(subLabel);
                this._gaugeStrip.add_child(card);
                this._gaugeCards.set(pick.sensor.id, {arc, valLabel, subLabel});
            }
        }

        for (const pick of picks) {
            const entry = this._gaugeCards.get(pick.sensor.id);
            if (!entry)
                continue;
            const s = pick.sensor;
            if (s.sensor_type === 'temperature') {
                const st = s.status ?? tempStatus(s.value, s.crit_temp, s.max_temp);
                const maxScale = s.crit_temp ?? 100;
                const minScale = 20;
                const frac = (s.value - minScale) / Math.max(1, maxScale - minScale);
                entry.arc.setState(frac, STATUS_RGB[st] ?? STATUS_RGB.normal);
                entry.valLabel.text = formatGaugeTemp(s.value, unit);
                setStatusStyle(entry.valLabel, statusClass(st));
            } else if (s.unit === '%') {
                const pct = Math.max(0, Math.min(100, s.value));
                const st = pct <= 15 ? 'critical' : (pct <= 25 ? 'warm' : 'battery');
                entry.arc.setState(pct / 100, STATUS_RGB[st]);
                entry.valLabel.text = `${Math.round(pct)}%`;
                setStatusStyle(entry.valLabel, statusClass(st));
            } else if (s.unit === 'RPM') {
                const rpm = Math.max(0, s.value);
                entry.arc.setState(Math.min(1, rpm / 5000), rpm > 0 ? STATUS_RGB.normal : STATUS_RGB.idle);
                entry.valLabel.text = rpm >= 1000 ? `${(rpm / 1000).toFixed(1)}k` : `${Math.round(rpm)}`;
                setStatusStyle(entry.valLabel, rpm > 0 ? 'thermals-normal' : null);
            } else {
                entry.arc.setState(0.5, STATUS_RGB.idle);
                entry.valLabel.text = `${s.value}`;
                setStatusStyle(entry.valLabel, null);
            }
        }
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();

        if (this._pollSourceId) {
            GLib.Source.remove(this._pollSourceId);
            this._pollSourceId = 0;
        }
        if (this._configDebounceId) {
            GLib.Source.remove(this._configDebounceId);
            this._configDebounceId = 0;
        }
        if (this._feedbackSourceId) {
            GLib.Source.remove(this._feedbackSourceId);
            this._feedbackSourceId = 0;
        }
        if (this._configMonitor) {
            if (this._configMonitorId)
                this._configMonitor.disconnect(this._configMonitorId);
            this._configMonitor.cancel();
            this._configMonitor = null;
        }
        for (const id of this._settingsChangedIds)
            this._settings.disconnect(id);
        this._settingsChangedIds = [];

        if (this._menuOpenChangedId) {
            this.menu.disconnect(this._menuOpenChangedId);
            this._menuOpenChangedId = 0;
        }

        super.destroy();
    }
});

export default class ThermalsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._positionChangedId = this._settings.connect('changed::panel-position', () => {
            this._recreateIndicator();
        });
        this._createIndicator();
    }

    _createIndicator() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        const position = this._settings.get_string('panel-position') || 'right';
        this._indicator = new ThermalsIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, position);
    }

    _recreateIndicator() {
        this._createIndicator();
    }

    disable() {
        if (this._positionChangedId && this._settings) {
            this._settings.disconnect(this._positionChangedId);
            this._positionChangedId = 0;
        }
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._settings = null;
    }
}
