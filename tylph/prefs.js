import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {addLanguagePage} from './prefs/languages.js';

const ACCEPT_KEYS = [
    {id: 'space', label: 'Space and Tab'},
    {id: 'tab', label: 'Tab only'},
    {id: 'right', label: 'Right Arrow (→)'},
];

const RENDERING_MODES = [
    {id: 'overlay', label: 'Shell overlay',
        hint: 'GNOME draws the suggestion if it fits beside the cursor. The app receives it only when you accept.'},
    {id: 'auto', label: 'Automatic',
        hint: 'Prefers the overlay. Switches to native preedit for Firefox line wraps or missing cursor positions in Firefox and GTK4.'},
    {id: 'native', label: 'Native preedit',
        hint: 'The app positions and wraps temporary text. Precise browser positioning can dim Firefox suggestions. The app controls underlining.'},
];

export default class TylphPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_title('Tylph — Effortless typing on GNOME');
        window.set_default_size(600, 720);

        const generalPage = new Adw.PreferencesPage({
            title: 'Typing',
            icon_name: 'preferences-desktop-keyboard-symbolic',
        });
        window.add(generalPage);

        const coreGroup = new Adw.PreferencesGroup({
            title: 'Inline Predictive Text and Autocorrect',
            description: 'Complete words and phrases while you type. All suggestions run on this device.',
        });
        generalPage.add(coreGroup);

        const suggestionsRow = new Adw.SwitchRow({
            title: 'Show inline predictive text',
            subtitle: 'Suggest words and phrases beside the cursor',
        });
        settings.bind('inline-suggestions-enabled', suggestionsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(suggestionsRow);

        const nextWordRow = new Adw.SwitchRow({
            title: 'Next-word predictions',
            subtitle: 'Predict the likely next word after Space using context',
        });
        settings.bind('next-word-predictions-enabled', nextWordRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(nextWordRow);

        const phrasesRow = new Adw.SwitchRow({
            title: 'Multi-word phrase completions',
            subtitle: 'Suggest natural short phrases (e.g. "you doing", "so much", "as possible")',
        });
        settings.bind('multi-word-phrases-enabled', phrasesRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(phrasesRow);

        const autocorrectRow = new Adw.SwitchRow({
            title: 'Correct spelling automatically',
            subtitle: 'Fix typos on Space or punctuation (press Backspace to revert)',
        });
        settings.bind('autocorrect-enabled', autocorrectRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(autocorrectRow);

        const capIRow = new Adw.SwitchRow({
            title: 'Auto-capitalize standalone "i"',
            subtitle: 'Automatically change standalone lowercase "i" to "I" in English',
        });
        settings.bind('auto-capitalize-i', capIRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(capIRow);

        const pillRow = new Adw.SwitchRow({
            title: 'Show correction and undo pill',
            subtitle: 'Display a compact pill for clear typos and recent autocorrections',
        });
        settings.bind('autocorrect-show-pill', pillRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        coreGroup.add(pillRow);

        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior',
        });
        generalPage.add(behaviorGroup);

        const acceptModel = new Gtk.StringList();
        ACCEPT_KEYS.forEach(item => acceptModel.append(item.label));
        const acceptRow = new Adw.ComboRow({
            title: 'Accept prediction key',
            use_subtitle: true,
            model: acceptModel,
        });
        const currentAccept = settings.get_string('accept-key');
        acceptRow.selected = Math.max(0, ACCEPT_KEYS.findIndex(item => item.id === currentAccept));
        acceptRow.connect('notify::selected', () => {
            const chosen = ACCEPT_KEYS[acceptRow.selected];
            if (chosen)
                settings.set_string('accept-key', chosen.id);
        });
        behaviorGroup.add(acceptRow);

        const minPrefixRow = new Adw.SpinRow({
            title: 'Minimum prefix length',
            subtitle: 'Characters required before showing word completions',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 5,
                step_increment: 1,
                page_increment: 1,
                value: settings.get_int('min-prefix-length'),
            }),
        });
        settings.bind('min-prefix-length', minPrefixRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(minPrefixRow);

        addLanguagePage(window, settings);

        const renderingGroup = new Adw.PreferencesGroup({
            title: 'Rendering and Alignment',
        });
        generalPage.add(renderingGroup);

        const renderModel = new Gtk.StringList();
        RENDERING_MODES.forEach(item => renderModel.append(item.label));
        const renderRow = new Adw.ComboRow({
            title: 'Inline rendering mode',
            use_subtitle: true,
            model: renderModel,
        });
        const currentRender = settings.get_string('rendering-mode');
        renderRow.selected = Math.max(0, RENDERING_MODES.findIndex(item => item.id === currentRender));
        const renderHint = new Gtk.Label({
            label: RENDERING_MODES[renderRow.selected].hint,
            css_classes: ['dim-label'],
            wrap: true,
            xalign: 0,
            margin_top: 8,
            margin_start: 12,
            margin_end: 12,
        });
        renderRow.connect('notify::selected', () => {
            const chosen = RENDERING_MODES[renderRow.selected];
            if (chosen) {
                renderHint.label = chosen.hint;
                settings.set_string('rendering-mode', chosen.id);
            }
        });
        renderingGroup.add(renderRow);
        renderingGroup.add(renderHint);

        const appearanceGroup = new Adw.PreferencesGroup();
        generalPage.add(appearanceGroup);
        const browserRow = new Adw.SwitchRow({
            title: 'Precise browser positioning',
            subtitle: 'Use AT-SPI for positions, font and colors in browser fields. GNOME may turn on system-wide toolkit accessibility and leave it enabled.',
        });
        settings.bind('browser-geometry-enabled', browserRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(browserRow);

        const hintRow = new Adw.SwitchRow({
            title: 'Show accept key hint badge',
            subtitle: 'Show the acceptance key beside Shell overlay suggestions',
        });
        settings.bind('show-tab-hint', hintRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(hintRow);

        const indicatorRow = new Adw.SwitchRow({
            title: 'Show top bar indicator',
            subtitle: 'Quick toggle and per-app pause menu in the top panel',
        });
        settings.bind('show-panel-indicator', indicatorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(indicatorRow);

        const opacityRow = new Adw.SpinRow({
            title: 'Suggestion opacity (%)',
            subtitle: 'Applies to the overlay and verified Firefox preedit. Other apps control their native text color.',
            adjustment: new Gtk.Adjustment({
                lower: 35,
                upper: 100,
                step_increment: 5,
                page_increment: 10,
                value: settings.get_int('ghost-opacity'),
            }),
        });
        settings.bind('ghost-opacity', opacityRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(opacityRow);

        const fontScaleRow = new Adw.SpinRow({
            title: 'Overlay font scale (%)',
            subtitle: '76% matches the measured font when available. Adjust to make suggestions larger or smaller.',
            adjustment: new Gtk.Adjustment({
                lower: 55,
                upper: 110,
                step_increment: 2,
                page_increment: 5,
                value: settings.get_int('font-scale-percent'),
            }),
        });
        settings.bind('font-scale-percent', fontScaleRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(fontScaleRow);

        const offsetRow = new Adw.SpinRow({
            title: 'Overlay vertical baseline offset (px)',
            adjustment: new Gtk.Adjustment({
                lower: -8,
                upper: 8,
                step_increment: 1,
                page_increment: 2,
                value: settings.get_int('baseline-offset'),
            }),
        });
        settings.bind('baseline-offset', offsetRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(offsetRow);

        const privacyPage = new Adw.PreferencesPage({
            title: 'Privacy',
            icon_name: 'security-high-symbolic',
        });
        window.add(privacyPage);

        const privacyGroup = new Adw.PreferencesGroup({
            title: 'Privacy and Learning',
            description: 'Tylph skips fields marked sensitive by the app. Exclude apps that handle private text.',
        });
        privacyPage.add(privacyGroup);

        const xwaylandRow = new Adw.SwitchRow({
            title: 'Suggestions in XWayland apps',
            subtitle: 'Use IBus and accessibility to read up to 96 characters before the cursor. ' +
                'Tylph does not learn from these fields. GNOME may leave toolkit accessibility enabled.',
        });
        settings.bind('xwayland-enabled', xwaylandRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(xwaylandRow);

        const learnRow = new Adw.SwitchRow({
            title: 'Adapt from typing',
            subtitle: 'Store word and phrase counts on this device to improve suggestions',
        });
        settings.bind('learn-personal-words', learnRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(learnRow);

        const clearRow = new Adw.ActionRow({
            title: 'Clear learned words',
            subtitle: 'Delete your local adaptive vocabulary and n-gram history',
        });
        const clearBtn = new Gtk.Button({
            label: 'Clear',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        clearBtn.connect('clicked', () => {
            const file = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/tylph/learned.json`);
            try {
                if (file.query_exists(null))
                    file.delete(null);
            } catch {
                clearRow.subtitle = 'Could not delete the local history file.';
                return;
            }
            settings.set_uint('learning-reset', (settings.get_uint('learning-reset') + 1) >>> 0);
            clearBtn.sensitive = false;
            clearBtn.label = 'Cleared';
        });
        clearRow.add_suffix(clearBtn);
        privacyGroup.add(clearRow);

        const debugRow = new Adw.SwitchRow({
            title: 'Debug logging',
            subtitle: 'Log startup, rendering changes and browser positioning failures',
        });
        settings.bind('debug-logging', debugRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(debugRow);

        const excludedGroup = new Adw.PreferencesGroup({
            title: 'Excluded Applications',
            description: 'Tylph stays paused in these app IDs or WM classes (terminals and code editors by default).',
        });
        privacyPage.add(excludedGroup);

        const addRow = new Adw.ActionRow({
            title: 'Add application ID or WM class',
        });
        const entry = new Gtk.Entry({
            placeholder_text: 'e.g. org.gnome.Ptyxis',
            valign: Gtk.Align.CENTER,
            hexpand: true,
        });
        const addBtn = new Gtk.Button({
            label: 'Add',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        addRow.add_suffix(entry);
        addRow.add_suffix(addBtn);
        excludedGroup.add(addRow);

        const appRows = [];
        const rebuildList = () => {
            for (const row of appRows)
                excludedGroup.remove(row);
            appRows.length = 0;

            const list = settings.get_strv('excluded-apps');
            for (const appId of list) {
                const row = new Adw.ActionRow({title: appId, use_markup: false});
                const removeBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                    tooltip_text: `Remove ${appId}`,
                });
                removeBtn.connect('clicked', () => {
                    const updated = settings.get_strv('excluded-apps').filter(item => item !== appId);
                    settings.set_strv('excluded-apps', updated);
                    rebuildList();
                });
                row.add_suffix(removeBtn);
                excludedGroup.add(row);
                appRows.push(row);
            }
        };

        const addEntry = () => {
            const val = entry.text.trim();
            if (!val)
                return;
            const list = settings.get_strv('excluded-apps');
            if (!list.some(item => item.toLowerCase() === val.toLowerCase())) {
                list.push(val);
                settings.set_strv('excluded-apps', list);
                rebuildList();
            }
            entry.text = '';
        };
        addBtn.connect('clicked', addEntry);
        entry.connect('activate', addEntry);

        rebuildList();
    }
}
