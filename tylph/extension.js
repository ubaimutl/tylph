import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {matchingExclusion} from './engine/appExclusions.js';
import {enabledLanguages, resolveLanguage} from './engine/languages.js';
import {CaretTracker} from './engine/caretTracker.js';
import {overlayAnchor} from './engine/placement.js';
import {advancePreview, confirmsPreview, partialNextWord, suggestionDelay} from './engine/continuation.js';
import {Predictor} from './engine/predictor.js';
import {SpellChecker} from './engine/spellcheck.js';
import {WordTracker} from './engine/wordTracker.js';
import {BrowserCaret} from './shell/browserCaret.js';
import {GhostOverlay} from './shell/ghostOverlay.js';
import {isXwayland, XwaylandInput} from './shell/xwaylandInput.js';
import {InputHook} from './shell/inputHook.js';
import {PanelIndicator} from './shell/panelIndicator.js';

const MODIFIER_SHORTCUT_MASK =
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.SUPER_MASK;

const PURE_MODIFIER_KEYS = new Set([
    Clutter.KEY_Shift_L, Clutter.KEY_Shift_R,
    Clutter.KEY_Control_L, Clutter.KEY_Control_R,
    Clutter.KEY_Alt_L, Clutter.KEY_Alt_R,
    Clutter.KEY_Super_L, Clutter.KEY_Super_R,
    Clutter.KEY_Meta_L, Clutter.KEY_Meta_R,
    Clutter.KEY_Caps_Lock, Clutter.KEY_Num_Lock,
    Clutter.KEY_ISO_Level3_Shift, Clutter.KEY_ISO_Level5_Shift,
]);

const BOUNDARY_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?']);
const NAV_KEYS = new Set([
    Clutter.KEY_Left,
    Clutter.KEY_Right,
    Clutter.KEY_Up,
    Clutter.KEY_Down,
    Clutter.KEY_Home,
    Clutter.KEY_End,
    Clutter.KEY_Page_Up,
    Clutter.KEY_Page_Down,
]);

const SPACE_ACCEPT_SETTLE_US = 85_000;
const PREVIEW_TIMEOUT_MS = 115;

function keyvalToChar(keyval) {
    const unicode = Clutter.keysym_to_unicode(keyval);
    if (!unicode || unicode < 0x20 || unicode === 0x7f)
        return '';
    return String.fromCodePoint(unicode);
}

export default class TylphExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        this._tracker = new WordTracker();
        this._overlay = new GhostOverlay(this._settings, () => this._resetTransientState());
        this._caret = new CaretTracker((text, fontSizePx) =>
            this._overlay.measureTextWidth(text, fontSizePx));
        const nativeLength = () => {
            const text = this._inputHook?.nativePreeditText;
            return text && this._tracker.atBufferEnd && this._inputHook.getFocusedToolkit() === 'firefox'
                ? Array.from(text).length : 0;
        };
        this._browserCaret = new BrowserCaret(
            () => this._onBrowserCaret(), nativeLength,
            () => this._useNativePreedit() ? 0 : this._tracker.getState().wordLength,
            msg => this._debug(msg));
        this._pendingInsertion = null;

        this._currentSuggestion = null;
        this._currentCorrection = null;
        this._preview = null;
        this._evalTimerId = 0;
        this._lastEditUs = 0;
        this._showAfterUs = 0;
        this._typing = false;

        this._windowTracker = Shell.WindowTracker.get_default();
        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            this._refreshFocusApp();
            this._resetTransientState();
        });
        this._refreshFocusApp();

        this._inputHook = new InputHook({
            onFocusIn: () => {
                this._refreshFocusApp();
                this._resetTransientState();
                this._syncLanguage();
            },
            onFocusOut: () => {
                this._resetTransientState();
            },
            onReset: () => this._resetTransientState(),
            onCursorLocation: cursor => {
                this._onCursorLocation(cursor);
            },
            onSurrounding: (text, cursor, anchor) => {
                if (!this._isActive() || this._inputHook.nativePreeditText !== null)
                    return;
                const pending = this._tracker.pendingTypedString;
                const change = this._tracker.setSurrounding(text, cursor, anchor);
                if (!change.changed)
                    return;
                if (!this._preview || !confirmsPreview(this._preview,
                    this._tracker.getState({includePending: true}), pending, change.inserted))
                    this._clearSuggestions();
                const fontSizePx = this._overlay.estimateFontSizePx(this._caret.lastRawRect);
                this._caret.onSurrounding(change, fontSizePx);
                if (pending && !this._tracker.hasPendingTypedChars)
                    this._browserCaret.refresh();
                this._scheduleEvaluate();
            },
            onContentTypeChanged: () => {
                if (this._isBlockedField())
                    this._resetTransientState();
                else {
                    this._syncTextSources();
                    this._scheduleEvaluate(20);
                }
            },
            onInputSourceChanged: () => {
                if (this._syncLanguage())
                    this._resetTransientState();
            },
            onKeyEvent: event => this._handleKeyEvent(event),
        });

        this._predictor = new Predictor(`${this.path}/data`, {language: this._typingLanguage()});
        this._spellchecker = new SpellChecker(this._predictor);
        this._xwayland = null;
        this._inputHook.install();
        this._syncTextSources();

        this._indicator = null;
        this._syncIndicator();

        this._settingsChangedId = this._settings.connect('changed', (_settings, key) => {
            this._xwayland?.clear();
            if (key === 'show-panel-indicator') {
                this._syncIndicator();
            } else if (['language', 'additional-languages', 'pack-revision'].includes(key)) {
                this._syncLanguage(key === 'pack-revision');
                this._resetTransientState();
            } else if (key === 'learning-reset') {
                this._predictor.clearLearned();
                this._clearSuggestions();
            } else if (['enabled', 'excluded-apps', 'xwayland-enabled', 'inline-suggestions-enabled'].includes(key)) {
                this._refreshFocusApp();
                this._resetTransientState();
            } else if (key === 'rendering-mode' || key === 'browser-geometry-enabled') {
                this._debug(`Rendering mode: ${this._settings.get_string('rendering-mode')}`);
                this._clearSuggestions();
                this._syncTextSources();
                this._scheduleEvaluate(15);
            } else if (
                key === 'next-word-predictions-enabled' ||
                key === 'multi-word-phrases-enabled' ||
                key === 'min-prefix-length' ||
                key === 'autocorrect-enabled' ||
                key === 'autocorrect-show-pill' ||
                key === 'ghost-opacity' ||
                key === 'baseline-offset' ||
                key === 'font-scale-percent' ||
                key === 'show-tab-hint' ||
                key === 'accept-key'
            ) {
                this._scheduleEvaluate(15);
            }
        });

        this._debug('Tylph enabled');
    }

    disable() {
        this._typing = false;
        this._cancelEvaluate();
        this._clearSuggestions();
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }

        this._indicator?.destroy();
        this._indicator = null;

        this._xwayland?.destroy();
        this._xwayland = null;
        this._inputHook?.uninstall();
        this._inputHook = null;
        this._browserCaret.stop();
        this._browserCaret = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._predictor?.destroy();
        this._predictor = null;

        this._caret = null;
        this._spellchecker = null;
        this._tracker = null;
        this._windowTracker = null;
        this._focusApp = null;
        this._exclusion = null;
        this._pendingInsertion = null;
        this._settings = null;
    }

    _debug(msg) {
        if (this._settings?.get_boolean('debug-logging'))
            console.log(`[Tylph] ${msg}`);
    }

    _resetTransientState() {
        this._lastEditUs = 0;
        this._showAfterUs = 0;
        this._typing = false;
        this._pendingInsertion = null;
        this._cancelEvaluate();
        this._tracker.reset();
        const native = !this._exclusion && this._settings.get_boolean('enabled') &&
            !isXwayland(global.display.focus_window);
        this._caret.reset(native ? this._inputHook.getFocusedToolkit() : 'other');
        this._clearSuggestions();
        this._overlay.hidePill();
        this._browserCaret.invalidate();
        this._syncTextSources();
    }

    _syncTextSources() {
        const win = global.display.focus_window;
        const eligible = this._settings.get_boolean('enabled') && !this._exclusion;
        const x11 = isXwayland(win);
        if (this._settings.get_boolean('enabled') && this._settings.get_boolean('xwayland-enabled') &&
            this._settings.get_boolean('inline-suggestions-enabled')) {
            this._xwayland ??= new XwaylandInput(this._settings, this._overlay,
                state => this._predictions(state, null, false), msg => this._debug(msg));
            this._xwayland.focus(eligible && x11 && win.get_pid() > 0 ? win : null);
        } else if (this._xwayland) {
            this._xwayland.destroy();
            this._xwayland = null;
        }

        const enabled = this._settings.get_boolean('browser-geometry-enabled') &&
            eligible && !x11 &&
            (!this._inputHook.hasFocus || !this._isBlockedField()) &&
            ['firefox', 'chromium'].includes(this._inputHook.getFocusedToolkit());
        this._browserCaret.focus(enabled ? global.display.focus_window?.get_pid() ?? 0 : 0);
    }

    _onBrowserCaret() {
        const pending = this._pendingInsertion;
        if (pending && this._tracker.awaitingCommit) {
            const caret = this._browserCaret.resolve(pending.estimate, pending.cursor,
                global.display.focus_window, pending.offset);
            if (caret !== pending.estimate && caret.object === pending.object) {
                this._tracker.confirmInsertion(pending.text);
                const {x, y, width, height} = caret;
                this._caret.onCursorLocation({x, y, width, height});
                this._pendingInsertion = null;
            }
        }
        this._scheduleEvaluate(1);
    }

    _syncIndicator() {
        const want = this._settings.get_boolean('show-panel-indicator');
        if (want && !this._indicator) {
            this._indicator = new PanelIndicator(this, this._settings, () => this._focusApp);
        } else if (!want && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    _typingLanguage() {
        this._layoutName = this._inputHook.layoutName;
        return resolveLanguage(this._settings.get_string('language'), this._inputHook.currentInputSourceId,
            enabledLanguages(this._settings), {
                shortName: this._layoutName,
                multiple: this._inputHook.hasMultipleInputSources,
            });
    }

    _syncLanguage(reload = false) {
        const target = this._typingLanguage();
        const changed = this._predictor.language !== target;
        if (changed)
            this._spellchecker.reset();
        this._predictor.setLanguage(target, reload);
        return changed;
    }

    get activeLanguage() {
        return this._predictor.language;
    }

    _refreshFocusApp() {
        const win = global.display.focus_window;
        const app = win && this._windowTracker.get_window_app(win);
        const desktop = app && !app.is_window_backed() ? app : null;
        const wmClass = win?.get_wm_class() || null;
        const appId = desktop?.get_id()?.replace(/\.desktop$/, '') || wmClass;
        this._focusApp = {
            appId, wmClass,
            name: desktop?.get_name() || appId,
        };
        this._exclusion = matchingExclusion(this._focusApp, this._settings.get_strv('excluded-apps'));
    }

    _isBlockedField() {
        return this._inputHook.isSensitiveField || this._inputHook.isSpellcheckDisabled;
    }

    _isActive() {
        return this._inputHook.hasFocus &&
            this._settings.get_boolean('enabled') &&
            !this._exclusion &&
            !this._isBlockedField();
    }

    _useNativePreedit() {
        const mode = this._settings.get_string('rendering-mode');
        if (mode === 'auto' && ['ar', 'fa', 'he', 'ur'].includes(this.activeLanguage))
            return this._inputHook.hasNativePreeditSupport();
        if (mode === 'overlay')
            return false;
        if (mode === 'native')
            return this._inputHook.hasNativePreeditSupport();
        return this._inputHook.nativePreeditText !== null;
    }

    _getEstimatedCaret(state = this._tracker.getState()) {
        const fontSizePx = this._overlay.estimateFontSizePx(this._caret.lastRawRect);
        const estimate = this._caret.getEstimatedCaret(fontSizePx);
        const caret = this._browserCaret.resolve(estimate, state.cursor, global.display.focus_window);
        return overlayAnchor(caret, this._inputHook.getFocusedToolkit(),
            this._settings.get_boolean('browser-geometry-enabled'));
    }

    _isSecondaryAcceptKey(keyval) {
        const acceptKey = this._settings.get_string('accept-key');
        if (acceptKey === 'right')
            return keyval === Clutter.KEY_Right;
        return keyval === Clutter.KEY_Tab || keyval === Clutter.KEY_ISO_Left_Tab;
    }

    _canAccept(sug, liveState) {
        if (!sug || this._tracker.awaitingCommit || this._tracker.hasPendingTypedChars ||
            !liveState.isAtWordEnd || liveState.hasSelection)
            return false;
        return liveState.currentWord === sug.prefix && (!sug.isNextWord || liveState.trailingSpace);
    }

    _canSpaceAcceptSuggestion(sug, liveState, nowUs) {
        return this._canAccept(sug, liveState) && sug.spaceSafe &&
            nowUs - sug.shownAtUs >= SPACE_ACCEPT_SETTLE_US;
    }

    _handleKeyEvent(event) {
        if (!this._isActive())
            return false;

        if (this._inputHook.hasExternalPreedit) {
            this._resetTransientState();
            return false;
        }

        const keyval = event.get_key_symbol();
        if (PURE_MODIFIER_KEYS.has(keyval))
            return false;
        if (this._layoutName !== this._inputHook.layoutName && this._syncLanguage())
            this._resetTransientState();
        this._pendingInsertion = null;
        this._browserCaret.invalidate(true);

        const state = event.get_state();
        if (state & MODIFIER_SHORTCUT_MASK) {
            this._resetTransientState();
            return false;
        }

        const nowUs = GLib.get_monotonic_time();
        const ch = keyvalToChar(keyval);
        const wordState = this._tracker.getState({includePending: true});
        const acceptKey = this._settings.get_string('accept-key');

        if (keyval === Clutter.KEY_Escape) {
            if (this._currentSuggestion || this._currentCorrection || this._preview) {
                this._typing = false;
                this._cancelEvaluate();
                this._tracker.dismissCurrent(wordState);
                this._clearSuggestions();
                return true;
            }
            return false;
        }

        if (ch || keyval === Clutter.KEY_BackSpace) {
            const interval = this._lastEditUs ? (nowUs - this._lastEditUs) / 1000 : Infinity;
            this._showAfterUs = nowUs + 1000 * suggestionDelay(interval, ch === ' ');
            this._lastEditUs = nowUs;
        }

        if (keyval === Clutter.KEY_BackSpace) {
            this._typing = true;
            this._inputHook.clearNativePreedit();
            const action = this._tracker.getUndoableAction(nowUs);
            if (action && this._inputHook.hasSurroundingText &&
                this._tracker.canReplace(action.insertedText + action.triggerChar)) {
                const charsToDelete =
                    Array.from(action.insertedText).length +
                    Array.from(action.triggerChar).length;
                if (charsToDelete > 0 && this._inputHook.replaceBackward(charsToDelete, action.originalText)) {
                    if (action.kind === 'autocorrect')
                        this._spellchecker.ignoreWordForSession(action.originalText);
                    this._tracker.clearLastAction();
                    this._tracker.expectCommit();
                    this._tracker.dismissCurrent();
                    this._caret.markExpectingResync();
                    this._clearSuggestions();
                    this._overlay.hidePill();
                    return true;
                }
            }
            this._tracker.clearLastAction();
            this._overlay.hidePillIfMode('revert');
            if (this._tracker.hasSurrounding)
                this._tracker.expectCommit();
            else
                this._tracker.backspaceFallback();
            this._caret.markExpectingResync();
            this._clearSuggestions();
            this._scheduleEvaluate(35);
            return false;
        }

        const isSpace = keyval === Clutter.KEY_space;
        const isPunct = BOUNDARY_PUNCTUATION.has(ch);

        if (isSpace || isPunct) {
            this._typing = true;
            const activeSuggestion = this._currentSuggestion;
            this._inputHook.clearNativePreedit();
            this._tracker.clearLastAction();
            this._tracker.clearDismissed();

            const autocorrectEnabled = this._settings.get_boolean('autocorrect-enabled');
            const autoCapI = this._settings.get_boolean('auto-capitalize-i');
            let corr = null;

            if (autocorrectEnabled &&
                this._inputHook.hasSurroundingText &&
                this._tracker.canReplace(wordState.currentWord) &&
                wordState.isAtWordEnd &&
                wordState.isPureWord) {
                corr = this._spellchecker.getAutocorrect(wordState.currentWord, {
                    autoCapitalizeI: autoCapI,
                });
            }

            const isHighCertaintyCorrection = corr &&
                corr.replacement !== wordState.currentWord &&
                (corr.source === 'curated' || corr.source === 'capitalize');

            if (isHighCertaintyCorrection) {
                const deleteLen = Array.from(wordState.currentWord).length;
                const trigger = isSpace ? ' ' : ch;
                if (this._inputHook.replaceBackward(deleteLen, corr.replacement + trigger)) {
                    this._afterAutocorrect(wordState, corr.replacement, trigger);
                    return true;
                }
            }

            if (isSpace && acceptKey === 'space' &&
                this._canSpaceAcceptSuggestion(activeSuggestion, wordState, nowUs)) {
                const insertStr = activeSuggestion.isNextWord
                    ? `${activeSuggestion.word} `
                    : `${activeSuggestion.suffix} `;
                if (this._inputHook.commitText(insertStr)) {
                    const original = activeSuggestion.isNextWord ? '' : wordState.currentWord;
                    this._tracker.recordUndoableAction('accept', original, activeSuggestion.word, ' ');
                    if (this._settings.get_boolean('learn-personal-words'))
                        this._predictor.recordCommittedWord(activeSuggestion.word, wordState.prevWords);
                    this._tracker.expectCommit();
                    const caret = activeSuggestion.caret;
                    if (caret?.object) {
                        const advance = this._overlay.measureTextWidth(insertStr,
                            this._overlay.estimateFontSizePx(caret), caret.style);
                        this._pendingInsertion = {
                            text: insertStr,
                            cursor: wordState.cursor + Array.from(insertStr).length,
                            offset: caret.offset + Array.from(insertStr).length,
                            object: caret.object,
                            estimate: {...caret, x: caret.x + advance},
                        };
                    }
                    this._caret.markExpectingResync();
                    this._clearSuggestions();
                    this._scheduleEvaluate(65);
                    return true;
                }
            }

            if (corr && corr.replacement !== wordState.currentWord) {
                const deleteLen = Array.from(wordState.currentWord).length;
                const trigger = isSpace ? ' ' : ch;
                if (this._inputHook.replaceBackward(deleteLen, corr.replacement + trigger)) {
                    this._afterAutocorrect(wordState, corr.replacement, trigger);
                    return true;
                }
            }

            if (!this._tracker.awaitingCommit && wordState.isPureWord && wordState.wordLength >= 2 &&
                !/[a-z][A-Z]/.test(wordState.currentWord) &&
                this._settings.get_boolean('learn-personal-words'))
                this._predictor.recordCommittedWord(wordState.currentWord, wordState.prevWords);

            const inserted = isSpace ? ' ' : ch;
            this._tracker.recordPendingTypedChar(inserted);
            this._tracker.appendFallbackText(inserted);
            this._clearSuggestions();
            if (isSpace)
                this._scheduleEvaluate(45);
            return false;
        }

        if (this._isSecondaryAcceptKey(keyval) && this._currentSuggestion) {
            const sug = this._currentSuggestion;
            if (this._canAccept(sug, wordState)) {
                const commit = sug.isNextWord ? sug.word : sug.suffix;
                if (this._inputHook.commitText(commit)) {
                    const original = sug.isNextWord ? '' : wordState.currentWord;
                    this._tracker.recordUndoableAction('accept', original, sug.word, '');
                    if (this._settings.get_boolean('learn-personal-words'))
                        this._predictor.recordCommittedWord(sug.word, wordState.prevWords);
                    this._typing = false;
                    this._cancelEvaluate();
                    this._tracker.expectCommit();
                    this._caret.markExpectingResync();
                    this._clearSuggestions();
                    return true;
                }
            }
        }

        if (keyval === Clutter.KEY_Return || keyval === Clutter.KEY_KP_Enter ||
            keyval === Clutter.KEY_Tab || keyval === Clutter.KEY_ISO_Left_Tab ||
            keyval === Clutter.KEY_Delete || NAV_KEYS.has(keyval)) {
            this._resetTransientState();
            return false;
        }

        if (ch) {
            const previous = this._preview ?? this._currentSuggestion;
            const finished = previous?.suffix === ch && previous.prefix === wordState.currentWord &&
                wordState.isAtWordEnd && !wordState.hasSelection;
            this._typing = !finished;
            if (finished)
                this._cancelEvaluate();
            const preview = this._tracker.hasSurrounding && !this._tracker.awaitingCommit &&
                advancePreview(previous, wordState, ch);
            const native = this._inputHook.nativePreeditText !== null || this._preview?.native;
            if (preview && (native || this._overlay.advanceGhost(preview.suffix))) {
                if (native) {
                    this._inputHook.clearNativePreedit();
                    this._overlay.hideGhost();
                    preview.native = true;
                }
                preview.deadline = this._preview?.deadline ?? nowUs + PREVIEW_TIMEOUT_MS * 1000;
                this._preview = preview;
                this._currentSuggestion = null;
            } else {
                this._clearSuggestions();
            }
            this._overlay.hidePill();
            this._tracker.clearLastAction();
            this._tracker.recordPendingTypedChar(ch);
            this._tracker.appendFallbackText(ch);
            this._scheduleEvaluate(this._preview ? PREVIEW_TIMEOUT_MS : 35);
        }

        return false;
    }

    _afterAutocorrect(wordState, replacement, trigger) {
        this._preview = null;
        const caret = this._getEstimatedCaret();
        this._tracker.recordUndoableAction('autocorrect', wordState.currentWord, replacement, trigger);
        this._tracker.expectCommit();
        this._caret.markExpectingResync();
        this._currentSuggestion = null;
        this._currentCorrection = null;
        this._overlay.hideGhost();
        if (this._settings.get_boolean('autocorrect-show-pill') && caret) {
            this._overlay.showRevertPill(wordState.currentWord, caret);
        } else {
            this._overlay.hidePill();
        }
        if (this._settings.get_boolean('learn-personal-words'))
            this._predictor.recordCommittedWord(replacement, wordState.prevWords);
    }

    _onCursorLocation(cursor) {
        if (!this._isActive() || this._inputHook.hasExternalPreedit) {
            this._clearSuggestions();
            return;
        }

        const prev = this._caret.lastRawRect;
        const fontSizePx = this._overlay.estimateFontSizePx(cursor);
        const valid = this._caret.onCursorLocation(cursor, fontSizePx,
            GLib.get_monotonic_time(), this._tracker.pendingTypedString.length > 0);
        const moved = prev && (prev.x !== cursor.x || prev.y !== cursor.y ||
            prev.height !== cursor.height || prev.width !== cursor.width);
        if (valid && moved && this._currentSuggestion?.caret?.object)
            this._browserCaret.refresh(12);
        if (this._inputHook.nativePreeditText !== null)
            return;

        const sameLineStep = this._preview && prev && prev.y === cursor.y &&
            prev.height === cursor.height && cursor.x >= prev.x && cursor.x - prev.x <= 2 * prev.height;
        if (!valid || (!sameLineStep && !this._currentSuggestion?.caret?.object && moved))
            this._clearSuggestions();
        if (valid)
            this._scheduleEvaluate();
    }

    _cancelEvaluate() {
        if (this._evalTimerId) {
            GLib.Source.remove(this._evalTimerId);
            this._evalTimerId = 0;
        }
    }

    _scheduleEvaluate(delayMs = this._caret.settleMs) {
        if (!this._typing)
            return;
        const deadline = GLib.get_monotonic_time() + delayMs * 1000;
        if (this._evalTimerId && this._evalDeadline <= deadline)
            return;
        this._cancelEvaluate();
        this._evalDeadline = deadline;
        this._evalTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._evalTimerId = 0;
            this._evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    _evaluate() {
        if (!this._typing || !this._isActive() || this._inputHook.hasExternalPreedit ||
            this._tracker.awaitingCommit) {
            this._clearSuggestions();
            return;
        }

        if (this._tracker.hasPendingTypedChars) {
            const remaining = this._preview && this._preview.deadline - GLib.get_monotonic_time();
            if (remaining > 0)
                this._scheduleEvaluate(Math.ceil(remaining / 1000));
            else
                this._clearSuggestions();
            return;
        }

        const now = GLib.get_monotonic_time();
        const continuing = this._preview && !this._preview.native && now < this._preview.deadline;
        if (!continuing && !this._currentSuggestion && now < this._showAfterUs) {
            if (this._preview && !this._preview.native)
                this._overlay.hideGhost();
            this._scheduleEvaluate(Math.ceil((this._showAfterUs - now) / 1000));
            return;
        }

        const previous = this._preview ?? this._currentSuggestion;
        const state = this._tracker.getState();
        const autoNative = this._settings.get_string('rendering-mode') === 'auto' &&
            this._tracker.atBufferEnd && this._inputHook.hasNativePreeditSupport() &&
            ['gtk4', 'firefox'].includes(this._inputHook.getFocusedToolkit());
        const caret = this._getEstimatedCaret(state);
        if (continuing && !caret && state.isAtWordEnd && !state.hasSelection) {
            this._scheduleEvaluate(Math.ceil((this._preview.deadline - now) / 1000));
            return;
        }
        this._preview = null;
        const useNative = this._useNativePreedit() || (autoNative && !caret);
        if (!useNative && !caret) {
            this._clearSuggestions();
            return;
        }

        if (!state.isAtWordEnd || state.hasSelection) {
            this._clearSuggestions();
            return;
        }

        const {suggestion, correction} = this._tracker.isDismissed(state)
            ? {suggestion: null, correction: null}
            : this._predictions(state, previous, this._inputHook.hasSurroundingText);
        const showPill = this._settings.get_boolean('autocorrect-show-pill');
        const spaceMode = this._settings.get_string('accept-key') === 'space';

        if (suggestion && this._currentSuggestion &&
            suggestion.word === this._currentSuggestion.word &&
            suggestion.prefix === this._currentSuggestion.prefix &&
            suggestion.isNextWord === this._currentSuggestion.isNextWord) {
            suggestion.shownAtUs = this._currentSuggestion.shownAtUs;
        }

        this._currentSuggestion = null;
        this._currentCorrection = correction;
        if (suggestion) {
            this._overlay.hidePillIfMode('correct');
            const displayFontPx = !useNative && caret
                ? this._overlay.estimateFontSizePx(caret, state.currentWord) : null;
            const needsWrap = displayFontPx && autoNative && caret.object &&
                !this._overlay.fitsInline(suggestion.suffix, caret, displayFontPx);
            const newComposition = this._inputHook.nativePreeditText !== suggestion.suffix;
            if ((useNative || needsWrap) && this._inputHook.showNativePreedit(suggestion.suffix)) {
                if (newComposition) {
                    this._overlay.hideGhost();
                    this._browserCaret.refresh(12);
                } else {
                    this._overlay.dimNative(caret);
                }
                suggestion.caret = caret;
                this._currentSuggestion = suggestion;
                return;
            }

            this._inputHook.clearNativePreedit();
            if (caret) {
                const hint = spaceMode && !suggestion.spaceSafe ? 'Tab' : null;
                const shown = this._overlay.showGhost(suggestion.suffix, caret, displayFontPx, hint);
                if (shown) {
                    if (shown.suffix !== suggestion.suffix) {
                        suggestion.suffix = shown.suffix;
                        suggestion.word = suggestion.prefix + shown.suffix;
                    }
                    if (shown.clipped)
                        suggestion.spaceSafe = false;
                    suggestion.caret = caret;
                    this._currentSuggestion = suggestion;
                    return;
                }
            }
        }
        this._inputHook.clearNativePreedit();
        this._overlay.hideGhost();
        if (correction && showPill && caret)
            this._overlay.showCorrectionPill(correction.replacement, caret);
        else
            this._overlay.hidePillIfMode('correct');
    }

    _predictions(state, previous, allowCorrection) {
        const minPrefix = this._settings.get_int('min-prefix-length');
        const suggestionsEnabled = this._settings.get_boolean('inline-suggestions-enabled');
        const nextWordEnabled = this._settings.get_boolean('next-word-predictions-enabled');
        const allowPhrases = this._settings.get_boolean('multi-word-phrases-enabled');
        const autocorrectEnabled = this._settings.get_boolean('autocorrect-enabled');
        const showPill = this._settings.get_boolean('autocorrect-show-pill');

        let suggestion = null;
        let correction = null;

        if (state.currentWord && state.isPureWord) {
            const isCommonPrefix = this._predictor.isCommonWordPrefix(state.currentWord);

            if (suggestionsEnabled) {
                const belowMinimum = state.wordLength < minPrefix;
                const pred = belowMinimum
                    ? nextWordEnabled && partialNextWord(previous, state.currentWord, allowPhrases)
                    : this._predictor.predictCompletion(state.currentWord, state.prevWords,
                        {minLength: minPrefix, allowPhrases});
                if (pred) {
                    suggestion = {
                        word: pred.word,
                        suffix: pred.suffix,
                        prefix: state.currentWord,
                        isNextWord: false,
                        fromNextWord: belowMinimum,
                        spaceSafe: pred.spaceSafe,
                        shownAtUs: GLib.get_monotonic_time(),
                    };
                }
            }

            if (!suggestion &&
                autocorrectEnabled &&
                showPill &&
                allowCorrection &&
                state.wordLength >= 3) {
                const corr = this._spellchecker.getLiveCorrectionPreview(
                    state.currentWord,
                    {isCommonPrefix},
                );
                if (corr && corr.replacement !== state.currentWord)
                    correction = {word: state.currentWord, replacement: corr.replacement};
            }
        } else if (!state.currentWord && state.trailingSpace &&
            suggestionsEnabled && nextWordEnabled && state.prevWords.length > 0) {
            const next = this._predictor.predictNextWord(state.prevWords, {
                isSentenceStart: state.isSentenceStart,
                allowPhrases,
            });
            if (next) {
                suggestion = {
                    word: next.word,
                    suffix: next.suffix,
                    prefix: '',
                    isNextWord: true,
                    spaceSafe: true,
                    shownAtUs: GLib.get_monotonic_time(),
                };
            }
        }
        return {suggestion, correction};
    }

    _clearSuggestions() {
        this._preview = null;
        this._currentSuggestion = null;
        this._currentCorrection = null;
        this._inputHook?.clearNativePreedit();
        this._overlay?.hideGhost();
        this._overlay?.hidePillIfMode('correct');
    }
}
