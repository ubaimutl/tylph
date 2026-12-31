import Atspi from 'gi://Atspi';
import IBus from 'gi://IBus';

import {isCaretRect} from './caretTracker.js';
import {caretBounds} from './placement.js';

export function acceptsInput(purpose, hints) {
    const {FREE_FORM, ALPHA, NAME} = IBus.InputPurpose;
    const {NO_SPELLCHECK, PRIVATE, HIDDEN_TEXT} = IBus.InputHints;
    return [FREE_FORM, ALPHA, NAME].includes(purpose) &&
        !(hints & (NO_SPELLCHECK | PRIVATE | HIDDEN_TEXT));
}

function hasState(states, flag) {
    return Boolean(states[flag >> 5] & (1 << (flag & 31)));
}

export function editableField(role, states, attrs) {
    return [Atspi.Role.ENTRY, Atspi.Role.TEXT].includes(role) &&
        hasState(states, Atspi.StateType.FOCUSED) && editableText(states, attrs);
}

export function editableParagraph(role, states, attrs) {
    return role === Atspi.Role.PARAGRAPH && editableText(states, attrs);
}

function editableText(states, attrs) {
    const {EDITABLE, SHOWING, VISIBLE, READ_ONLY} = Atspi.StateType;
    if (![EDITABLE, SHOWING, VISIBLE].every(flag => hasState(states, flag)) || hasState(states, READ_ONLY))
        return false;

    const type = attrs['text-input-type'] ?? attrs.type ?? 'text';
    return ['text', 'search', 'textarea'].includes(type.toLowerCase()) &&
        attrs.spellcheck !== 'false' && attrs['aria-readonly'] !== 'true' &&
        !/password|one-time-code|^cc-/i.test(attrs.autocomplete ?? '');
}

export function xwaylandCaret(cursor, frame, glyph, field) {
    if (!isCaretRect(cursor) || !caretBounds(cursor, frame))
        return null;
    if (!glyph || !field)
        return cursor;
    const [x, y, width, height] = glyph;
    const [left, top, w, h] = field;
    if (width <= 0 || height <= 0 || width > height * 2 ||
        x < left || y < top || x + width > left + w || y + height > top + h ||
        Math.abs(x + width - cursor.x) > height * 2 ||
        Math.abs(y - cursor.y) > height / 3)
        return cursor;
    const caret = {x: x + width, y, width: 0, height, fieldLeft: left,
        fieldTop: top, fieldRight: left + w, fieldBottom: top + h};
    return isCaretRect(caret) && caretBounds(caret, frame) ? caret : cursor;
}
