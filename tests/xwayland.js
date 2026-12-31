import Atspi from 'gi://Atspi';
import GLib from 'gi://GLib';
import {XwaylandText} from '../tylph/shell/xwaylandText.js';
import IBus from 'gi://IBus';
import {acceptsInput, editableField, xwaylandCaret} from '../tylph/engine/xwayland.js';

export function testXwayland(equal) {
    const {FREE_FORM, PASSWORD, PIN, TERMINAL, URL, EMAIL, NUMBER} = IBus.InputPurpose;
    equal(acceptsInput(FREE_FORM, 0), true, 'Ordinary IBus context');
    for (const purpose of [PASSWORD, PIN, TERMINAL, URL, EMAIL, NUMBER, undefined])
        equal(acceptsInput(purpose, 0), false, 'Skip sensitive or unknown purposes');
    for (const hint of ['NO_SPELLCHECK', 'PRIVATE', 'HIDDEN_TEXT'])
        equal(acceptsInput(FREE_FORM, IBus.InputHints[hint]), false, 'Skip IBus ' + hint);

    const {ENTRY, TEXT, PASSWORD_TEXT, TERMINAL: terminal} = Atspi.Role;
    const {FOCUSED, EDITABLE, VISIBLE, SHOWING, READ_ONLY} = Atspi.StateType;
    const flags = [FOCUSED, EDITABLE, VISIBLE, SHOWING];
    const states = bits => bits.reduce((words, bit) => {
        words[bit >> 5] |= 1 << (bit & 31);
        return words;
    }, [0, 0]);
    const valid = states(flags);
    equal(editableField(ENTRY, valid, {tag: 'div'}), true, 'Editable web textbox');
    equal(editableField(TEXT, valid, {toolkit: 'GTK'}), true, 'GTK entry');
    for (const role of [PASSWORD_TEXT, terminal, Atspi.Role.LABEL])
        equal(editableField(role, valid, {}), false, 'Require ordinary text role');
    for (const flag of flags)
        equal(editableField(TEXT, states(flags.filter(bit => bit !== flag)), {}), false,
            'Require visible focused editable field');
    equal(editableField(TEXT, states([...flags, READ_ONLY]), {}), false, 'Skip read-only fields');
    for (const attrs of [{type: 'password'}, {'text-input-type': 'email'},
        {autocomplete: 'one-time-code'}, {spellcheck: 'false'}])
        equal(editableField(ENTRY, valid, attrs), false, 'Skip private or disabled inputs');

    const frame = {x: 0, y: 32, width: 1200, height: 768};
    const cursor = {x: 107, y: 168, width: 0, height: 28};
    const field = [48, 157, 478, 62];
    equal(xwaylandCaret(cursor, frame, [107, 169, 8, 27], field).x, 115,
        'Verified glyph takes precedence over delayed IBus position');
    equal(xwaylandCaret(cursor, frame, null, null), cursor, 'GTK supplies only IBus geometry');
    for (const glyph of [[185, 141, 0, 0], [100, 300, 10, 25], [390, 168, 9, 28]])
        equal(xwaylandCaret(cursor, frame, glyph, field), cursor, 'Avoid unverified inline placement');
    equal(xwaylandCaret({...cursor, y: 1}, frame, null, null), null, 'Reject off-window caret');
    equal(xwaylandCaret(null, frame, null, null), null, 'Require IBus geometry');
}

export async function testXwaylandReads(equal) {
    const field = Object.create(XwaylandText.prototype);
    field._sender = ':1.23';
    const requested = [];
    const parent = {
        GetRole: [Atspi.Role.ENTRY],
        GetState: [[1124211072, 64]],
        GetAttributes: [{'xml-roles': 'textbox'}],
        GetNSelections: [0],
    };
    const replies = {
        GetRole: [Atspi.Role.ENTRY],
        GetState: [[1124211072, 64]],
        GetAttributes: [{}],
        CaretOffset: [new GLib.Variant('i', 120)],
        CharacterCount: [new GLib.Variant('i', 120)],
        GetNSelections: [0],
        GetText: ['a'.repeat(95) + 'ش'],
    };
    field._bus = {
        call(_name, path, _iface, method, params, _type, _flags, _timeout, _cancel, finish) {
            if (method === 'Get')
                method = params.deepUnpack()[1];
            if (method === 'GetText')
                requested.push(params.deepUnpack());
            finish(this, (path === '/parent' ? parent : replies)[method]);
        },
        call_finish(reply) {
            return {deepUnpack: () => reply};
        },
    };
    const read = () => field.read('/field', 120, () => true, false);
    for (const [key, value] of [
        ['GetRole', Atspi.Role.PASSWORD_TEXT],
        ['GetState', [0, 0]],
        ['GetAttributes', {type: 'password'}],
        ['GetNSelections', 1],
        ['CaretOffset', new GLib.Variant('i', 119)],
        ['CharacterCount', new GLib.Variant('i', 121)],
    ]) {
        const original = replies[key];
        replies[key] = [value];
        equal(await read(), null, 'Reject unsafe ' + key);
        replies[key] = original;
    }
    await field.read('/field', 120, () => false, false);
    equal(requested, [], 'No text read from a private, selected or stale field');
    equal((await read()).before, replies.GetText[0], 'Unicode context from the active field');
    equal(requested, [[24, 120]], 'Read only the last 96 characters');

    replies.GetRole = [Atspi.Role.PARAGRAPH];
    replies.GetState = [[1124073856, 0]];
    replies.Parent = [new GLib.Variant('(so)', [':1.99', '/parent'])];
    equal(await read(), null, 'Never follow a parent in another client');
    replies.Parent = [new GLib.Variant('(so)', [field._sender, '/parent'])];
    parent.GetRole = [Atspi.Role.PASSWORD_TEXT];
    equal(await read(), null, 'Skip paragraphs in password fields');
    parent.GetRole = [Atspi.Role.ENTRY];
    parent.GetNSelections = [1];
    equal(await read(), null, 'Skip an editor with a selection across paragraphs');
    parent.GetNSelections = [0];
    equal(requested.length, 1, 'No additional reads for unverified paragraphs');
    equal((await read()).before, replies.GetText[0], 'Use the active paragraph in a verified textbox');
}
