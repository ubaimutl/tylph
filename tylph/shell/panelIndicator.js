import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {matchingExclusion, toggleExclusion} from '../engine/appExclusions.js';
import {enabledLanguages, languageName} from '../engine/languages.js';

export const PanelIndicator = GObject.registerClass(
class PanelIndicator extends PanelMenu.Button {
    _init(extension, settings, getApp) {
        super._init(0.0, 'Tylph', false);
        this._extension = extension;
        this._settings = settings;
        this._app = null;

        this._icon = new St.Icon({
            gicon: new Gio.FileIcon({file: extension.dir.resolve_relative_path('data/tylph-symbolic.svg')}),
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);

        this._enabledSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Enable Tylph', this._settings.get_boolean('enabled'));
        this._enabledSwitch.connect('toggled', (_item, state) => {
            this._settings.set_boolean('enabled', state);
        });
        this.menu.addMenuItem(this._enabledSwitch);

        this._suggestionsSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Inline Predictive Text', this._settings.get_boolean('inline-suggestions-enabled'));
        this._suggestionsSwitch.connect('toggled', (_item, state) => {
            this._settings.set_boolean('inline-suggestions-enabled', state);
        });
        this.menu.addMenuItem(this._suggestionsSwitch);

        this._autocorrectSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Autocorrect', this._settings.get_boolean('autocorrect-enabled'));
        this._autocorrectSwitch.connect('toggled', (_item, state) => {
            this._settings.set_boolean('autocorrect-enabled', state);
        });
        this.menu.addMenuItem(this._autocorrectSwitch);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._languageMenu = new PopupMenu.PopupSubMenuMenuItem('Language');
        this.menu.addMenuItem(this._languageMenu);

        this._appPauseItem = new PopupMenu.PopupMenuItem('Pause in Current App');
        this._appPauseItem.label.add_style_class_name('tylph-panel-app');
        this._appPauseItem.connect('activate', () => this._toggleCurrentAppExcluded());
        this.menu.addMenuItem(this._appPauseItem);

        const prefsItem = new PopupMenu.PopupMenuItem('Preferences…');
        prefsItem.connect('activate', () => this._extension.openPreferences());
        this.menu.addMenuItem(prefsItem);

        this.menu.connect('open-state-changed', (_menu, isOpen) => {
            this._app = isOpen ? getApp() : null;
            if (isOpen)
                this._refresh();
        });

        this._settingsChangedId = this._settings.connect('changed', () => {
            this._syncIcon();
            if (this.menu.isOpen)
                this._syncControls();
        });
        this._syncIcon();
        Main.panel.addToStatusArea('tylph', this, 1, 'right');
    }

    _syncIcon() {
        const enabled = this._settings.get_boolean('enabled');
        this._icon.opacity = enabled ? 255 : 120;
    }

    _refresh() {
        const menu = this._languageMenu.menu;
        menu.removeAll();
        const active = this._extension.activeLanguage;
        this._languageMenu.label.text = 'Language · ' + languageName(active);
        const choice = this._settings.get_string('language');
        const options = [['system', 'System language'], ['auto', 'Follow keyboard'],
            ...enabledLanguages(this._settings).map(code => [code, languageName(code)])];
        for (const [code, title] of options) {
            const item = menu.addAction(title, () => this._settings.set_string('language', code));
            if (choice.split('_')[0] === code)
                item.setOrnament(PopupMenu.Ornament.DOT);
        }
        this._syncControls();
    }

    _syncControls() {
        this._enabledSwitch.setToggleState(this._settings.get_boolean('enabled'));
        this._suggestionsSwitch.setToggleState(this._settings.get_boolean('inline-suggestions-enabled'));
        this._autocorrectSwitch.setToggleState(this._settings.get_boolean('autocorrect-enabled'));

        const app = this._app;
        const match = app && matchingExclusion(app, this._settings.get_strv('excluded-apps'));
        this._appPauseItem.visible = Boolean(app?.appId) && !match?.shared;
        if (this._appPauseItem.visible) {
            const name = app.name || app.appId;
            this._appPauseItem.label.text = match ? `Resume in ${name}` : `Pause in ${name}`;
        }
    }

    _toggleCurrentAppExcluded() {
        if (!this._app)
            return;
        const rules = toggleExclusion(this._app, this._settings.get_strv('excluded-apps'));
        if (rules)
            this._settings.set_strv('excluded-apps', rules);
    }

    destroy() {
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        super.destroy();
    }
});
