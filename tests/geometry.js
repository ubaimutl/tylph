import {
    caretBounds, ghostPlacement, nativeLines, nativeRange, overlayAnchor, ParagraphOffsets, resolveBrowserCaret,
} from '../tylph/engine/placement.js';
import {editorStyle, fitFont, fontDescription, matchAdvance} from '../tylph/engine/typography.js';
import {CaretTracker} from '../tylph/engine/caretTracker.js';

function line(toolkit) {
    const tracker = new CaretTracker(text => Array.from(text).length * 10);
    tracker.reset(toolkit);
    const rect = (x, y, ms, pending = true) =>
        tracker.onCursorLocation({x, y, width: 0, height: 20}, 15, ms * 1000, pending);
    const text = (inserted, ms) =>
        tracker.onSurrounding({changed: true, inserted}, 15, ms * 1000);
    const position = () => {
        const {x, y} = tracker.getEstimatedCaret();
        return [x, y];
    };
    rect(490, 90, 0, false);
    return {rect, text, position};
}

export function runGeometryTests(equal) {
    for (const toolkit of ['gtk4', 'chromium']) {
        const wrapped = line(toolkit);
        wrapped.rect(40, 110, 30);
        wrapped.text('a', 35);
        equal(wrapped.position(), [40, 110], `${toolkit} wrap before text`);
        wrapped.text('b', 42);
        equal(wrapped.position(), [50, 110], `${toolkit} wrap only accounts for one update`);

        const repeated = line(toolkit);
        repeated.rect(50, 110, 30);
        repeated.rect(50, 110, 32);
        repeated.text('ab', 35);
        equal(repeated.position(), [50, 110], `${toolkit} duplicated wrap before a batch`);

        const sameLine = line(toolkit);
        sameLine.rect(500, 90, 30);
        sameLine.rect(500, 90, 32);
        sameLine.text('a', 35);
        equal(sameLine.position(), [500, 90], `${toolkit} duplicated advance before text`);

        const delayed = line(toolkit);
        delayed.rect(40, 110, 30);
        delayed.rect(40, 110, 120);
        delayed.text('a', 130);
        equal(delayed.position(), [50, 110], `${toolkit} duplicate does not refresh stale frame`);

        const textFirst = line(toolkit);
        textFirst.text('a', 30);
        textFirst.rect(40, 110, 35, false);
        equal(textFirst.position(), [40, 110], `${toolkit} wrap after text`);
        textFirst.text('b', 40);
        equal(textFirst.position(), [50, 110], `${toolkit} next key follows text-first wrap`);
    }

    const gecko = line('firefox');
    gecko.rect(40, 110, 30);
    gecko.text('a', 35);
    equal(gecko.position(), [50, 110], 'Firefox still reports the pre-key position on wrap');

    const echo = line('firefox');
    echo.rect(500, 90, 30, false);
    echo.rect(500, 90, 32);
    echo.text('a', 35);
    equal(echo.position(), [510, 90], 'Firefox pre-key echo supersedes the last layout');

    const frame = {x: 0, y: 33, width: 1080, height: 687};
    const chat = {offset: 40, object: 'chat', glyph: [301, 553, 7, 23], field: [227, 529, 328, 48]};
    const end = {x: 542, y: 586, width: 0, height: 24};
    const reflow = resolveBrowserCaret(end, chat, 40, frame, frame, 1);
    equal([reflow.x, reflow.y], [308, 586], 'composer grows upward, line wraps at same Y');
    const moved = {...chat, glyph: [301, 525, 7, 23], field: [227, 501, 328, 48]};
    equal(resolveBrowserCaret(end, moved, 40, frame, frame, 1, reflow).y,
        558, 'move with a verified composer after layout');
    const doubled = {...chat, glyph: chat.glyph.map(x => x * 2), field: chat.field.map(x => x * 2)};
    equal(resolveBrowserCaret(end, doubled, 40, frame, frame, 1.5),
        {...reflow, transform: {...reflow.transform, factor: 2}}, 'integer backing buffer on fractional monitor');
    const shadow = {...frame, x: -8, y: 25};
    const shifted = {...end, x: 300, y: 578};
    equal(resolveBrowserCaret(shifted, chat, 40, shadow, frame, 1, reflow),
        reflow, 'reflow cannot switch to the closer shadow origin');
    const editor = {...reflow, object: 'chat'};
    const bounds = caretBounds(editor, frame);
    equal(bounds, {left: 227, top: 562, right: 555, bottom: 610}, 'all four field edges');
    equal(caretBounds({...editor, x: 226}, frame), null, 'left of the editor');
    equal(caretBounds({...editor, y: 561}, frame), null, 'above the editor');
    equal(caretBounds({...editor, y: 588}, frame), null, 'below the editor');
    equal(ghostPlacement(editor, bounds, 23, 2), null, 'do not offset a suggestion below the field');
    equal(ghostPlacement(editor, bounds, 23, 0),
        {x: 308, y: 586, maxWidth: 247}, 'verified glyph ends at the first free pixel');
    equal(overlayAnchor(editor, 'firefox', true), editor, 'use a verified glyph');
    equal(overlayAnchor(end, 'firefox', true), null, 'no guessed Firefox line with precise positioning');
    const lag = {...end, unmeasuredChars: 'a'};
    equal(overlayAnchor(lag, 'firefox', false), lag, 'allow a single Gecko pre-key rectangle');
    equal(overlayAnchor({...lag, unmeasuredChars: 'ab'}, 'firefox', false), null, 'skip a stale line');
    for (const toolkit of ['gtk4', 'chromium']) {
        equal(overlayAnchor(lag, toolkit, false), null, toolkit + ' waits for layout');
        equal(overlayAnchor(end, toolkit, false), end, toolkit + ' uses a complete layout');
    }

    const offsets = new ParagraphOffsets();
    const paragraph = (offset, cursor, object = 'field', stable = false) =>
        resolveBrowserCaret(reflow, {...chat, object, offset, stable}, cursor,
            frame, frame, 1, null, offsets) !== reflow;
    equal(paragraph(85, 19), false, 'unverified document and paragraph offsets');
    equal(paragraph(85, 19), false, 'duplicate sample does not count twice');
    equal(paragraph(86, 20), true, 'matched paragraph advances');
    equal(paragraph(86, 20, 'new'), false, 'no cross-field offset reuse');
    equal(paragraph(86, 20, 'new', true), true, 'coalesced edits confirmed by settled offset');
    equal(paragraph(19, 20, 'new', true), false, 'pending browser offset rejected');
    const blocks = new ParagraphOffsets();
    equal(blocks.match('reply', 7, 51, true), false, 'block offset needs confirmation');
    equal(blocks.match('reply', 7, 51, true, true), true, 'settled rich editor block offset');
    equal(blocks.match('reply', 7, 52, true, true), false, 'old glyph after new input');
    equal(blocks.match('reply', 8, 52, true), true, 'fresh glyph in the same paragraph');
    equal(blocks.match('other', 8, 52, true), false, 'block adjustment stays in its own field');

    const a = [308, 553, 7, 23];
    const b = [324, 553, 13, 23];
    equal(nativeRange(reflow, chat.glyph, a, b, 3),
        {x: 308, y: 586, width: 29, height: 23}, 'shade only the native suffix');
    equal(nativeRange(reflow, chat.glyph, a, [324, 577, 13, 23], 3),
        null, 'never shade across two lines');
    equal(nativeRange(reflow, chat.glyph, [294, 553, 7, 23], b, 3),
        null, 'never shade the typed prefix');
    equal(nativeRange(reflow, chat.glyph, a, [0, 0, 0, 0], 3),
        null, 'missing suffix geometry');
    const narrow = {...editor, fieldBottom: 650};
    const wrapped = [a, [227, 585, 9, 23], [236, 585, 12, 23]];
    const second = {x: 227, y: 618, width: 21, height: 23};
    equal(nativeLines(narrow, chat.glyph, [a, b], 3),
        [{x: 308, y: 586, width: 29, height: 23}], 'one native line needs only its two endpoints');
    equal(nativeLines(narrow, chat.glyph, wrapped, 3),
        [{x: 308, y: 586, width: 7, height: 23}, second], 'two shades leave the line gap clear');
    equal(nativeLines(narrow, chat.glyph, wrapped.slice(1), 2), [second], 'whole suffix wraps');
    equal(nativeLines(editor, chat.glyph, wrapped, 3), null, 'second line outside the field');
    equal(nativeLines(narrow, chat.glyph, wrapped, 4), null, 'missing a wrapped character');
    equal(nativeLines(narrow, chat.glyph, [a, wrapped[1], [250, 585, 7, 23]], 3),
        null, 'unrelated characters between glyphs');
    equal(nativeLines(narrow, chat.glyph, [a, wrapped[1], [227, 613, 7, 23]], 3),
        null, 'third line is not a two-line range');
    const attrs = editorStyle({'family-name': 'Liberation Sans', size: '12',
        weight: '700', 'font-style': 'italic', 'fg-color': '227,227,227', 'bg-color': '30,31,32'});
    equal(attrs.px, 16, 'Firefox reports points');
    equal(attrs.background, [30, 31, 32], 'dark editor background');
    const font = fontDescription('Sans', 16, attrs);
    equal([font.get_family(), font.get_weight(), font.get_size_is_absolute()],
        ['Liberation Sans', 700, true], 'measured face and absolute size');
    equal(editorStyle({'family-name': 'fake; color: red'}).family, null, 'invalid family ignored');
    equal(editorStyle({'bg-color': '256,0,0'}).background, null, 'invalid color ignored');
    equal(fitFont(19, 76, attrs, 19), 16, 'browser face uses reported size');
    equal(fitFont(38, 76, attrs, 19), 32, 'zoomed browser face');
    equal(matchAdvance(16, 42, 40.89), 16.5, 'fractional browser scale from a measured prefix');
    equal(matchAdvance(16, 18, 17), 16, 'short prefix cannot calibrate font size');
    equal(matchAdvance(16, 60, 40.89), 16, 'ignore incompatible browser and Pango widths');
    equal(fitFont(43, 76) >= fitFont(42, 76), true, 'no size collapse at tall carets');
    equal(fitFont(56, 76) > 40, true, 'large fallback text');
}
