import GLib from 'gi://GLib';

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}'’\-_/@\\]/u;
const PURE_WORD_RE = /^[\p{L}\p{M}'’-]+$/u;
const SENTENCE_END_RE = /[.!?\n]\s*$/;
const UNDO_TTL_US = 4_000_000;
const MAX_FALLBACK_BUFFER = 160;
const MAX_PENDING_CHARS = 12;

function normalizeSpaces(text) {
    return text.replace(/\p{Zs}/gu, ' ');
}

function insertedText(previous, before, pending) {
    if (previous === before)
        return '';
    if (previous !== null && before.startsWith(previous))
        return before.slice(previous.length);

    const line = previous?.split('\n').at(-1) ?? '';
    const chars = Array.from(before);
    for (let n = 0; n <= Math.min(chars.length, MAX_PENDING_CHARS); n++) {
        const retained = chars.slice(0, chars.length - n).join('');
        const added = chars.slice(chars.length - n).join('');
        if (line && retained && (line.endsWith(retained) || retained.endsWith(line)) &&
            (Math.min(line.length, retained.length) >= 3 || pending.startsWith(added)))
            return added;
        if (n > 0 && !line && pending.startsWith(added))
            return added;
    }
    return previous === null ? '' : null;
}

export class WordTracker {
    constructor() {
        this.reset();
    }

    reset() {
        this._before = null;
        this._nextChar = '';
        this._hasSelection = false;
        this._fallbackBuffer = '';
        this._pending = [];
        this._awaitingCommit = false;
        this._confirmedInsert = '';
        this._lastAction = null;
        this._dismissedKey = null;
    }

    get hasSurrounding() {
        return this._before !== null;
    }

    get atBufferEnd() {
        return this.hasSurrounding && !this._nextChar && !this._hasSelection && !this._confirmedInsert;
    }

    get pendingTypedString() {
        return this._pending.join('');
    }

    get hasPendingTypedChars() {
        return this.hasSurrounding && this._pending.length > 0;
    }

    get awaitingCommit() {
        return this._awaitingCommit;
    }

    expectCommit() {
        this.clearFallback();
        this._awaitingCommit = this.hasSurrounding;
    }

    confirmInsertion(text) {
        this._confirmedInsert += text;
        this._awaitingCommit = false;
    }

    canReplace(text) {
        return this.hasSurrounding && !this._hasSelection && !this.hasPendingTypedChars &&
            !this._awaitingCommit && !this._confirmedInsert && this._before.endsWith(text);
    }

    clearPendingTypedChars() {
        this._pending = [];
    }

    recordPendingTypedChar(ch) {
        if (!ch)
            return;
        this._pending.push(normalizeSpaces(ch));
        if (this._pending.length > MAX_PENDING_CHARS)
            this._pending.shift();
    }

    setSurrounding(text, cursor, anchor) {
        const previous = this._before;
        const oldNext = this._nextChar;
        const oldSelection = this._hasSelection;
        if (text === null || text === undefined) {
            this._before = null;
            this._nextChar = '';
            this._hasSelection = false;
            this._awaitingCommit = false;
            this._confirmedInsert = '';
            return {changed: previous !== null, inserted: null};
        }

        const chars = Array.from(normalizeSpaces(String(text)));
        const pos = Math.max(0, Math.min(cursor ?? chars.length, chars.length));
        this._before = chars.slice(0, pos).join('');
        this._nextChar = chars[pos] ?? '';
        this._hasSelection = pos !== Math.max(0, Math.min(anchor ?? pos, chars.length));
        const changed = previous !== this._before || oldNext !== this._nextChar ||
            oldSelection !== this._hasSelection;
        if (!changed)
            return {changed: false, inserted: ''};

        const pending = this.pendingTypedString;
        const base = previous !== null && previous !== this._before
            ? previous + this._confirmedInsert : previous;
        const inserted = insertedText(base, this._before, pending);
        if (previous !== this._before || this._hasSelection) {
            this._awaitingCommit = false;
            this._confirmedInsert = '';
            if (inserted && pending.startsWith(inserted)) {
                this._pending.splice(0, Array.from(inserted).length);
            } else if (inserted !== '' || this._hasSelection) {
                this.clearPendingTypedChars();
            }
        }
        if (this._dismissedKey && !this.isDismissed())
            this.clearDismissed();
        return {changed, inserted};
    }

    appendFallbackText(ch) {
        if (!ch)
            return;
        this._fallbackBuffer += ch;
        if (this._fallbackBuffer.length > MAX_FALLBACK_BUFFER) {
            const chars = Array.from(this._fallbackBuffer);
            this._fallbackBuffer = chars.slice(chars.length - MAX_FALLBACK_BUFFER).join('');
        }
        const state = this.getState();
        if (this._dismissedKey && this._makeDismissKey(state) !== this._dismissedKey)
            this._dismissedKey = null;
    }

    backspaceFallback() {
        this._pending.pop();
        const chars = Array.from(this._fallbackBuffer);
        if (chars.length > 0) {
            chars.pop();
            this._fallbackBuffer = chars.join('');
        }
    }

    clearFallback() {
        this._fallbackBuffer = '';
        this.clearPendingTypedChars();
    }

    _makeDismissKey(state) {
        if (state.currentWord)
            return `w:${state.currentWord}`;
        return `n:${state.prevWords.join(' ')}`;
    }

    dismissCurrent(state = this.getState()) {
        this._dismissedKey = this._makeDismissKey(state);
    }

    clearDismissed() {
        this._dismissedKey = null;
    }

    isDismissed(state = null) {
        if (!this._dismissedKey)
            return false;
        const st = state ?? this.getState();
        return this._makeDismissKey(st) === this._dismissedKey;
    }

    recordUndoableAction(kind, originalText, insertedText, triggerChar = ' ') {
        this._lastAction = {
            kind,
            originalText,
            insertedText,
            triggerChar,
            timestamp: GLib.get_monotonic_time(),
        };
    }

    recordCorrection(originalWord, correctedWord, triggerChar = ' ') {
        this.recordUndoableAction('autocorrect', originalWord, correctedWord, triggerChar);
    }

    getUndoableAction(nowUs = GLib.get_monotonic_time()) {
        if (!this._lastAction)
            return null;
        if (nowUs - this._lastAction.timestamp > UNDO_TTL_US) {
            this._lastAction = null;
            return null;
        }
        return this._lastAction;
    }

    getRevertableCorrection(nowUs = GLib.get_monotonic_time()) {
        const action = this.getUndoableAction(nowUs);
        if (!action || action.kind !== 'autocorrect')
            return null;
        return {
            originalWord: action.originalText,
            correctedWord: action.insertedText,
            triggerChar: action.triggerChar,
            timestamp: action.timestamp,
        };
    }

    clearLastAction() {
        this._lastAction = null;
    }

    clearLastCorrection() {
        this._lastAction = null;
    }

    getState({includePending = false} = {}) {
        if (this.hasSurrounding) {
            const pending = includePending ? this.pendingTypedString : '';
            const before = this._before + this._confirmedInsert + pending;
            const chars = Array.from(before);
            return {
                ...this._parseBefore(before),
                lastChar: chars.at(-1) ?? '',
                cursor: chars.length,
                hasSelection: this._hasSelection,
                isAtWordEnd: !this._hasSelection && (!this._nextChar || /\s/.test(this._nextChar)),
                source: 'surrounding',
            };
        }

        const chars = Array.from(this._fallbackBuffer);
        const lastChar = chars.length > 0 ? chars[chars.length - 1] : '';
        return {
            ...this._parseBefore(this._fallbackBuffer),
            lastChar,
            cursor: chars.length,
            hasSelection: false,
            isAtWordEnd: true,
            source: 'fallback',
        };
    }

    _parseBefore(before) {
        if (!before) {
            return {
                currentWord: '',
                prevWord: null,
                prevWords: [],
                wordLength: 0,
                trailingSpace: false,
                isPureWord: false,
                isSentenceStart: true,
            };
        }

        const trailingSpace = /[ \t]$/.test(before);
        const chars = Array.from(before);

        let i = chars.length - 1;
        while (i >= 0 && WORD_CHAR_RE.test(chars[i]))
            i--;
        const currentWord = chars.slice(i + 1).join('');

        const prefixBeforeWord = chars.slice(0, i + 1).join('');
        const isSentenceStart = prefixBeforeWord.trim().length === 0 ||
            SENTENCE_END_RE.test(prefixBeforeWord);

        const prevWords = [];
        let pos = i;
        while (pos >= 0 && prevWords.length < 3) {
            let crossedSentence = false;
            while (pos >= 0 && !WORD_CHAR_RE.test(chars[pos])) {
                if (chars[pos] === '.' || chars[pos] === '!' || chars[pos] === '?' || chars[pos] === '\n')
                    crossedSentence = true;
                pos--;
            }
            if (crossedSentence || pos < 0)
                break;

            const end = pos + 1;
            while (pos >= 0 && WORD_CHAR_RE.test(chars[pos]))
                pos--;
            const token = chars.slice(pos + 1, end).join('');
            if (token)
                prevWords.unshift(token);
        }

        return {
            currentWord,
            prevWord: prevWords.length > 0 ? prevWords[prevWords.length - 1] : null,
            prevWords,
            wordLength: Array.from(currentWord).length,
            trailingSpace,
            isPureWord: currentWord.length > 0 && PURE_WORD_RE.test(currentWord),
            isSentenceStart,
        };
    }
}
