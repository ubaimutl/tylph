import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Soup from 'gi://Soup?version=3.0';

import {BUNDLED, DOWNLOADS, dictionaries, enabledLanguages, languageName, mainLanguage,
    packFile, parseWords} from '../engine/languages.js';

const REVISION = '525f9b560de45753a5ea01069454e72e9aa541c6';

export function verifiedWords(code, bytes) {
    if (bytes.get_size() > 4000000 ||
        GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes) !== DOWNLOADS[code])
        throw new Error('Vocabulary checksum mismatch');
    return parseWords(new TextDecoder('utf-8', {fatal: true}).decode(bytes.get_data()));
}

export async function download(code, cancel) {
    const file = packFile(code);
    if (!file)
        throw new Error('Unavailable language');
    const session = new Soup.Session({timeout: 30});
    const id = code === 'nb' ? 'no' : code;
    const url = `https://raw.githubusercontent.com/hermitdave/FrequencyWords/${REVISION}/content/2018/${id}/${id}_50k.txt`;
    const message = Soup.Message.new('GET', url);
    message.add_flags(Soup.MessageFlags.NO_REDIRECT);
    const bytes = await new Promise((resolve, reject) => {
        session.send_and_read_async(message, 0, cancel, (source, result) => {
            try {
                resolve(source.send_and_read_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    if (message.status_code !== 200)
        throw new Error('Invalid response');
    const words = verifiedWords(code, bytes);
    const parent = file.get_parent();
    if (!parent.query_exists(null))
        parent.make_directory_with_parents(cancel);
    file.replace_contents(new TextEncoder().encode(words.join('\n')), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancel);
}

function button(label) {
    return new Gtk.Button({label, valign: Gtk.Align.CENTER});
}

export function addLanguagePage(window, settings) {
    const page = new Adw.PreferencesPage({title: 'Languages', icon_name: 'preferences-desktop-locale-symbolic'});
    window.add(page);
    const main = mainLanguage();
    const local = dictionaries();
    const names = new Set([...BUNDLED, ...local.keys(), main]);
    const setup = new Adw.PreferencesGroup({title: 'Typing language',
        description: 'Follow the desktop language or switch with an enabled keyboard layout. Unrecognized layouts use the desktop language.'});
    page.add(setup);
    const active = new Adw.ComboRow({title: 'Use for typing', use_subtitle: true});
    const available = new Adw.ComboRow({title: 'Add a language', use_subtitle: true, enable_search: true});
    const add = button('Add');
    add.add_css_class('suggested-action');
    available.add_suffix(add);
    setup.add(active);
    setup.add(available);
    const group = new Adw.PreferencesGroup({title: 'My languages',
        description: 'Included languages work offline. Download adds more words from FrequencyWords on GitHub (CC BY-SA 4.0). No typing data is sent.'});
    page.add(group);
    const pending = new Map();
    const rows = [];
    const failures = new Set();
    let choices = [];
    let remaining = [];
    let rebuilding = false;

    function updatePacks() {
        settings.set_uint('pack-revision', (settings.get_uint('pack-revision') + 1) >>> 0);
        scheduleRefresh();
    }

    function refresh() {
        rebuilding = true;
        const enabled = enabledLanguages(settings, main);
        const choice = settings.get_string('language').split('_')[0];
        choices = ['system', 'auto', ...enabled];
        active.model = Gtk.StringList.new(['System · ' + languageName(main), 'Follow keyboard',
            ...enabled.map(languageName)]);
        active.selected = Math.max(0, choices.indexOf(choice));
        remaining = [...names].filter(code => !enabled.includes(code))
            .sort((a, b) => languageName(a).localeCompare(languageName(b)));
        available.model = Gtk.StringList.new(remaining.map(languageName));
        available.visible = remaining.length > 0;
        if (remaining.length)
            available.selected = 0;
        for (const row of rows)
            group.remove(row);
        rows.length = 0;
        for (const code of enabled) {
            const file = packFile(code);
            const installed = file?.query_exists(null);
            const sources = [];
            if (code === main)
                sources.push('System language');
            if (BUNDLED.includes(code))
                sources.push(installed ? 'Expanded vocabulary' : 'Included vocabulary');
            if (local.has(code))
                sources.push('System dictionary');
            else if (!BUNDLED.includes(code))
                sources.push('Install a UTF-8 Hunspell dictionary for word completion');
            if (failures.has(code))
                sources.push('Could not update vocabulary. Check the connection and try again.');
            const row = new Adw.ActionRow({title: languageName(code), subtitle: sources.join(' · ')});
            rows.push(row);
            group.add(row);
            if (file) {
                const action = button(pending.has(code) ? 'Downloading…' : installed ? 'Delete download' : 'Download');
                action.sensitive = !pending.has(code);
                action.connect('clicked', async () => {
                    const cancel = new Gio.Cancellable();
                    pending.set(code, cancel);
                    action.sensitive = false;
                    try {
                        if (installed)
                            file.delete(null);
                        else {
                            action.label = 'Downloading…';
                            await download(code, cancel);
                        }
                        failures.delete(code);
                    } catch {
                        if (!cancel.is_cancelled())
                            failures.add(code);
                    }
                    pending.delete(code);
                    if (cancel.is_cancelled())
                        return;
                    if (failures.has(code))
                        scheduleRefresh();
                    else
                        updatePacks();
                });
                row.add_suffix(action);
            }
            if (code !== main) {
                const remove = new Gtk.Button({icon_name: 'list-remove-symbolic', valign: Gtk.Align.CENTER,
                    tooltip_text: 'Remove ' + languageName(code), css_classes: ['flat']});
                remove.connect('clicked', () => {
                    pending.get(code)?.cancel();
                    if (settings.get_string('language').split('_')[0] === code)
                        settings.set_string('language', 'system');
                    settings.set_strv('additional-languages', enabled.filter(x => x !== main && x !== code));
                });
                row.add_suffix(remove);
            }
        }
        rebuilding = false;
    }

    active.connect('notify::selected', () => {
        if (!rebuilding && choices[active.selected])
            settings.set_string('language', choices[active.selected]);
    });
    add.connect('clicked', () => {
        const code = remaining[available.selected];
        if (code)
            settings.set_strv('additional-languages', [...enabledLanguages(settings).slice(1), code]);
    });
    let queued = 0;
    function scheduleRefresh() {
        if (!queued) {
            queued = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                queued = 0;
                refresh();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
    const ids = ['language', 'additional-languages'].map(key =>
        settings.connect('changed::' + key, scheduleRefresh));
    window.connect('close-request', () => {
        if (queued) {
            GLib.Source.remove(queued);
            queued = 0;
        }
        for (const id of ids)
            settings.disconnect(id);
        for (const cancel of pending.values())
            cancel.cancel();
        return false;
    });
    refresh();
}
