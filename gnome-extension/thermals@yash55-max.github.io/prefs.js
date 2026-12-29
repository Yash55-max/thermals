import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PANEL_METRICS = [
    {value: 'cpu', label: 'CPU temperature'},
    {value: 'gpu', label: 'GPU temperature'},
    {value: 'both', label: 'CPU and GPU'},
    {value: 'hottest', label: 'Hottest sensor'},
];

const PANEL_POSITIONS = [
    {value: 'left', label: 'Left'},
    {value: 'center', label: 'Center'},
    {value: 'right', label: 'Right'},
];

const TEMP_UNITS = [
    {value: 'celsius', label: 'Celsius (°C)'},
    {value: 'fahrenheit', label: 'Fahrenheit (°F)'},
];

function makeEnumRow(settings, key, title, subtitle, options) {
    const model = new Gtk.StringList();
    for (const opt of options)
        model.append(opt.label);

    const row = new Adw.ComboRow({
        title,
        subtitle,
        model,
    });

    const syncFromSettings = () => {
        const cur = settings.get_string(key);
        const idx = Math.max(0, options.findIndex(o => o.value === cur));
        if (row.selected !== idx)
            row.selected = idx;
    };

    syncFromSettings();
    row.connect('notify::selected', () => {
        const selected = options[row.selected];
        if (selected && settings.get_string(key) !== selected.value)
            settings.set_string(key, selected.value);
    });
    settings.connect(`changed::${key}`, syncFromSettings);
    return row;
}

export default class ThermalsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const displayGroup = new Adw.PreferencesGroup({
            title: 'Top Bar Display',
            description: 'Customize how Thermals appears in the GNOME top bar.',
        });
        page.add(displayGroup);

        displayGroup.add(makeEnumRow(
            settings,
            'panel-metric',
            'Displayed Metric',
            'Choose which temperature reading appears in the panel.',
            PANEL_METRICS
        ));

        displayGroup.add(makeEnumRow(
            settings,
            'panel-position',
            'Panel Position',
            'Place the indicator on the left, center, or right of the top bar.',
            PANEL_POSITIONS
        ));

        displayGroup.add(makeEnumRow(
            settings,
            'temp-unit',
            'Temperature Unit',
            'Unit used in the top bar and dropdown sensor list.',
            TEMP_UNITS
        ));

        const pollRow = new Adw.SpinRow({
            title: 'Refresh Interval',
            subtitle: 'Seconds between telemetry polls.',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 30,
                step_increment: 1,
                page_increment: 5,
                value: settings.get_int('poll-interval'),
            }),
        });
        pollRow.connect('notify::value', () => {
            const v = Math.round(pollRow.value);
            if (settings.get_int('poll-interval') !== v)
                settings.set_int('poll-interval', v);
        });
        settings.connect('changed::poll-interval', () => {
            const v = settings.get_int('poll-interval');
            if (Math.round(pollRow.value) !== v)
                pollRow.value = v;
        });
        displayGroup.add(pollRow);

        const iconRow = new Adw.SwitchRow({
            title: 'Show Icon',
            subtitle: 'Display the thermometer symbol next to the temperature.',
        });
        settings.bind('show-icon', iconRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(iconRow);

        const badgeRow = new Adw.SwitchRow({
            title: 'Show Profile Badge',
            subtitle: 'Display a compact active profile badge (Q / B / P).',
        });
        settings.bind('show-profile-badge', badgeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(badgeRow);

        const syncGroup = new Adw.PreferencesGroup({
            title: 'Terminal & Daemon Integration',
            description: 'All thermal controls share ~/.config/thermals/config.json with the thermals CLI and thermals.service.',
        });
        page.add(syncGroup);

        const cliRow = new Adw.EntryRow({
            title: 'Custom thermals CLI Path (optional)',
        });
        settings.bind('cli-path', cliRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        syncGroup.add(cliRow);
    }
}
