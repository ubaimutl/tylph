import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import IBus from 'gi://IBus';
import {InputMethod} from 'resource:///org/gnome/shell/misc/inputMethod.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {identifyToolkit} from '../engine/inputProfile.js';

const SENSITIVE_HINT_MASK =
    (Clutter.InputContentHintFlags?.SENSITIVE_DATA ?? 0) |
    (Clutter.InputContentHintFlags?.HIDDEN_TEXT ?? 0);

const NO_SPELLCHECK_MASK = Clutter.InputContentHintFlags?.NO_SPELLCHECK ?? 0;

function isSensitivePurpose(purpose) {
    if (!Clutter.InputContentPurpose)
        return false;
    return purpose === Clutter.InputContentPurpose.PASSWORD ||
        purpose === Clutter.InputContentPurpose.PIN ||
        purpose === Clutter.InputContentPurpose.TERMINAL ||
        purpose === Clutter.InputContentPurpose.URL ||
        purpose === Clutter.InputContentPurpose.EMAIL ||
        purpose === Clutter.InputContentPurpose.DIGITS ||
        purpose === Clutter.InputContentPurpose.NUMBER ||
        purpose === Clutter.InputContentPurpose.PHONE;
}

function detectToolkit(win, cache) {
    if (!win)
        return 'shell';
    if (cache.has(win))
        return cache.get(win);

    const ids = [win.get_wm_class?.(), win.get_wm_class_instance?.(), win.get_gtk_application_id?.()];
    let toolkit = identifyToolkit(ids);
    const pid = win.get_pid?.() ?? 0;
    if (toolkit === 'other' && pid > 0) {
        try {
            const file = Gio.File.new_for_path(`/proc/${pid}/maps`);
            const [ok, bytes] = file.load_contents(null);
            if (ok)
                toolkit = identifyToolkit(ids, new TextDecoder().decode(bytes));
        } catch {}
    }
    cache.set(win, toolkit);
    return toolkit;
}

export class InputHook {
    constructor(callbacks) {
        this._callbacks = callbacks;
        this._injections = new InjectionManager();
        this._consumedKeycodes = new Set();
        this._hasFocus = false;
        this._hints = 0;
        this._purpose = 0;
        this._inputSourceManager = Keyboard.getInputSourceManager();
        this._sourceChangedId = 0;
        this._keymapChangedId = 0;
        this._toolkitCache = new WeakMap();
        this._nativePreeditText = null;
        this._utf8Encoder = new TextEncoder();
    }

    get hasFocus() {
        return this._hasFocus;
    }

    get isSensitiveField() {
        return (this._hints & SENSITIVE_HINT_MASK) !== 0 || isSensitivePurpose(this._purpose);
    }

    get isSpellcheckDisabled() {
        return (this._hints & NO_SPELLCHECK_MASK) !== 0;
    }

    get currentInputSourceId() {
        return this._inputSourceManager.currentSource?.id;
    }

    get layoutName() {
        const {currentSource, keyboardManager} = this._inputSourceManager;
        if (currentSource?.type === 'ibus')
            return currentSource.shortName;
        return keyboardManager?.shortName || currentSource?.shortName;
    }

    get hasMultipleInputSources() {
        return Object.keys(this._inputSourceManager.inputSources).length > 1;
    }

    get nativePreeditText() {
        return this._nativePreeditText;
    }

    get hasExternalPreedit() {
        return this._nativePreeditText === null && Main.inputMethod.hasPreedit();
    }

    get hasSurroundingText() {
        const [text] = Main.inputMethod.getSurroundingText();
        return text != null;
    }

    getFocusedToolkit() {
        return detectToolkit(global.display.focus_window, this._toolkitCache);
    }

    hasNativePreeditSupport() {
        return Boolean(Clutter.PreeditStyleHint?.SUFFIX && Clutter.PreeditAttribute &&
            typeof Main.inputMethod.set_preedit_text_with_attrs === 'function');
    }

    showNativePreedit(text) {
        if (!text || !this.hasNativePreeditSupport())
            return false;
        if (this._nativePreeditText === text)
            return true;

        const end = this._utf8Encoder.encode(text).length;
        const hints = [Clutter.PreeditStyleHint.SUFFIX];
        if (Clutter.PreeditStyleHint.PREDICTION !== undefined)
            hints.push(Clutter.PreeditStyleHint.PREDICTION);
        const attrs = hints.map(hint => new Clutter.PreeditAttribute({hint, start: 0, end}));
        this._nativePreeditText = text;
        Main.inputMethod.set_preedit_text_with_attrs(text, 0, 0, Clutter.PreeditResetMode.CLEAR, attrs);
        return true;
    }

    clearNativePreedit() {
        if (this._nativePreeditText === null)
            return;
        this._nativePreeditText = null;
        Main.inputMethod.set_preedit_text(null, 0, 0, Clutter.PreeditResetMode.CLEAR);
    }

    _resetComposition() {
        this._nativePreeditText = null;
        this._consumedKeycodes.clear();
    }

    _consumeKey(event) {
        if (event.get_state() & IBus.ModifierType.IGNORED_MASK)
            return false;
        const keycode = event.get_key_code();
        if (event.type() === Clutter.EventType.KEY_RELEASE)
            return this._consumedKeycodes.delete(keycode);
        if (event.type() !== Clutter.EventType.KEY_PRESS || !this._callbacks.onKeyEvent(event))
            return false;
        this._consumedKeycodes.add(keycode);
        return true;
    }

    install() {
        const after = (method, callback) => {
            this._injections.overrideMethod(InputMethod.prototype, method, original => {
                return function (...args) {
                    original.apply(this, args);
                    if (this === Main.inputMethod)
                        callback(...args);
                };
            });
        };
        after('vfunc_focus_in', () => {
            this._hasFocus = true;
            this._resetComposition();
            this._callbacks.onFocusIn();
        });
        after('vfunc_focus_out', () => {
            this._hasFocus = false;
            this._resetComposition();
            this._callbacks.onFocusOut();
        });
        after('vfunc_reset', () => {
            this._resetComposition();
            this._callbacks.onReset();
        });
        after('vfunc_update_content_hints', hints => {
            this._hints = hints;
            this._callbacks.onContentTypeChanged();
        });
        after('vfunc_update_content_purpose', purpose => {
            this._purpose = purpose;
            this._callbacks.onContentTypeChanged();
        });
        after('vfunc_set_surrounding', this._callbacks.onSurrounding);
        after('vfunc_set_cursor_location', rect => this._callbacks.onCursorLocation({
            x: Math.round(rect.get_x()),
            y: Math.round(rect.get_y()),
            width: Math.round(rect.get_width()),
            height: Math.round(rect.get_height()),
        }));

        const hook = this;
        this._injections.overrideMethod(InputMethod.prototype, 'vfunc_filter_key_event', original => {
            return function (event) {
                if (this !== Main.inputMethod || !hook._consumeKey(event))
                    return original.call(this, event);
                this.notify_key_event(event, true);
                return true;
            };
        });
        this._sourceChangedId = this._inputSourceManager.connect('current-source-changed',
            this._callbacks.onInputSourceChanged);
        if (this._inputSourceManager.keyboardManager) {
            this._keymapChangedId = this._inputSourceManager.connect('keymap-changed',
                this._callbacks.onInputSourceChanged);
        }
    }

    uninstall() {
        this._injections.clear();
        this._inputSourceManager.disconnect(this._sourceChangedId);
        this._sourceChangedId = 0;
        if (this._keymapChangedId) {
            this._inputSourceManager.disconnect(this._keymapChangedId);
            this._keymapChangedId = 0;
        }
        this.clearNativePreedit();
        this._consumedKeycodes.clear();
    }

    commitText(text) {
        if (!text)
            return false;
        this.clearNativePreedit();
        Main.inputMethod.commit(text);
        return true;
    }

    replaceBackward(charCount, replacement) {
        if (charCount <= 0)
            return false;
        this.clearNativePreedit();
        Main.inputMethod.delete_surrounding(-charCount, charCount);
        if (replacement)
            Main.inputMethod.commit(replacement);
        return true;
    }
}
