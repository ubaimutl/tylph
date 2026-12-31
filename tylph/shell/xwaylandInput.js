import GLib from 'gi://GLib';
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WordTracker} from '../engine/wordTracker.js';
import {acceptsInput, xwaylandCaret} from '../engine/xwayland.js';
import {XwaylandText} from './xwaylandText.js';

export function isXwayland(win) {
    return (Meta.is_wayland_compositor?.() ?? true) && win?.get_client_type() === Meta.WindowClientType.X11;
}

export class XwaylandInput {
    constructor(settings, overlay, predict, log) {
        this._settings = settings;
        this._overlay = overlay;
        this._predict = predict;
        this._log = log;
        this._bindings = [];
        this._source = new XwaylandText((...args) => this._edit(...args), log);
        this._ibus = IBusManager.getIBusManager();
        this._signals = [
            this._ibus.connect('focus-in', () => this._resetField()),
            this._ibus.connect('focus-out', () => this._resetField()),
            this._ibus.connect('ready', () => this._resetField()),
            this._ibus.connect('set-content-type', (_manager, purpose, hints) => {
                this.clear();
                this._allowed = acceptsInput(purpose, hints);
            }),
            this._ibus.connect('set-cursor-location', (_manager, rect) => {
                if (this._shown && (rect.x !== this._cursor.x || rect.y !== this._cursor.y))
                    this.clear();
                this._cursor = rect;
            }),
        ];
    }

    focus(win) {
        this.clear();
        if (win === this._window)
            return;
        this._cursor = null;
        this._window = win;
        this._source.focus(win?.get_pid() ?? 0);
    }

    _resetField() {
        this.clear();
        this._cursor = null;
        this._allowed = false;
    }

    _active() {
        return this._allowed && this._window && global.display.focus_window === this._window &&
            this._window.has_focus() && !Main.inputMethod.currentFocus &&
            Keyboard.getInputSourceManager().currentSource?.type === 'xkb' &&
            Main.actionMode === Shell.ActionMode.NORMAL && this._ibus._panelService != null;
    }

    _edit(path, signal, detail, offset, length) {
        if (signal === 'StateChanged') {
            this.clear();
            return;
        }
        if (!this._active())
            return;
        if (signal === 'TextChanged' && detail === 'insert' && length > 0) {
            const commit = this._commit;
            this.clear();
            const end = offset + length;
            if (commit?.path === path && commit.end === end)
                return;
            const target = {path, end};
            this._editTarget = target;
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 155, () => {
                this._timer = 0;
                this._show(target).catch(() => this._log('XWayland field unavailable'));
                return GLib.SOURCE_REMOVE;
            });
        } else if (this._editTarget?.path === path) {
            if (signal === 'TextCaretMoved' && offset === this._editTarget.end)
                return;
            if (signal !== 'TextSelectionChanged' || this._shown)
                this.clear();
        }
    }

    async _show(target) {
        const current = () => this._editTarget === target && this._active();
        if (!current() || !this._cursor)
            return;
        const sample = await this._source.read(target.path, target.end, current);
        if (!sample || !current())
            return;
        const caret = xwaylandCaret(this._cursor, this._window.get_frame_rect(), sample.glyph, sample.field);
        if (!caret)
            return;
        const tracker = new WordTracker();
        tracker.setSurrounding(sample.before, target.end, target.end);
        const state = tracker.getState();
        const {suggestion} = this._predict(state);
        if (!suggestion)
            return;
        const right = this._settings.get_string('accept-key') === 'right';
        const hint = right ? '→' : 'Tab';
        const inline = caret !== this._cursor && !/[\u0590-\u08ff]/u.test(suggestion.word);
        const ghost = inline && this._overlay.showGhost(suggestion.suffix,
            {...caret, style: sample.style}, null, hint);
        if (!ghost && !this._overlay.showCandidate(suggestion.word, caret, hint))
            return;

        this._shown = {before: sample.before, suffix: ghost?.suffix ?? suggestion.suffix};
        if (!this._bind(right ? 'right' : 'tab', () => this._accept(target)) ||
            !this._bind('escape', () => this.clear()))
            this.clear();
    }

    _bind(key, handler) {
        const name = 'tylph-xwayland-' + key;
        const action = Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, handler);
        if (!action)
            return false;
        this._bindings.push(name);
        return true;
    }

    async _accept(target) {
        const shown = this._shown;
        this._hide();
        const current = () => this._editTarget === target && this._active();
        if (!shown || !current())
            return;
        const live = await this._source.read(target.path, target.end, current, false).catch(() => null);
        if (current() && live?.before === shown.before) {
            this.clear();
            this._commit = {path: target.path, end: target.end + Array.from(shown.suffix).length};
            this._ibus._panelService.commit_text(IBus.Text.new_from_string(shown.suffix));
        }
    }

    _hide() {
        for (const name of this._bindings)
            Main.wm.removeKeybinding(name);
        this._bindings = [];
        if (this._shown) {
            this._shown = null;
            this._overlay.hideGhost();
            this._overlay.hidePillIfMode('candidate');
        }
    }

    clear() {
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = 0;
        }
        this._commit = null;
        this._editTarget = null;
        this._hide();
    }

    destroy() {
        this.focus(null);
        this._source.destroy();
        for (const id of this._signals)
            this._ibus.disconnect(id);
    }
}
