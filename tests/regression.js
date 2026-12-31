import {testAppExclusions} from './appExclusions.js';
import {testContinuation} from './continuation.js';
import {testLanguages} from './languages.js';
import {testXwayland, testXwaylandReads} from './xwayland.js';
import {runGeometryTests} from './geometry.js';
import GLib from 'gi://GLib';
import {CaretTracker, isCaretRect} from '../tylph/engine/caretTracker.js';
import {identifyToolkit} from '../tylph/engine/inputProfile.js';
import {caretBounds, ghostPlacement, resolveBrowserCaret} from '../tylph/engine/placement.js';
import {Predictor} from '../tylph/engine/predictor.js';
import {SpellChecker} from '../tylph/engine/spellcheck.js';
import {WordTracker} from '../tylph/engine/wordTracker.js';

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    checks++;
}

function session(toolkit) {
    const words = new WordTracker();
    const caret = new CaretTracker(text =>
        Array.from(text).reduce((sum, ch) => sum + (ch === ' ' ? 5 : 10), 0));
    caret.reset(toolkit);
    let time = 0;
    return {
        words,
        caret,
        key(sequence) {
            for (const ch of sequence)
                words.recordPendingTypedChar(ch);
        },
        rect(x, y = 90, height = 20) {
            caret.onCursorLocation({x, y, height, width: 0}, 15, time += 5000,
                words.pendingTypedString.length > 0);
        },
        text(value, pos = Array.from(value).length, anchor = pos) {
            const change = words.setSurrounding(value, pos, anchor);
            caret.onSurrounding(change, 15, time += 5000);
        },
        at() {
            const rect = caret.getEstimatedCaret();
            return rect ? [rect.x, rect.y] : null;
        },
    };
}

equal(identifyToolkit(['org.mozilla.firefox'], 'libgtk-3.so'), 'firefox', 'Gecko owns its fields');
equal(identifyToolkit(['Firefox-esr']), 'firefox', 'Firefox ESR');
equal(identifyToolkit(['Brave-browser'], 'libgtk-4.so'), 'chromium', 'Blink outranks GTK');
equal(identifyToolkit(['org.example.Editor'], 'libgtk-4.so /opt/electron/resources'), 'chromium', 'Electron');
equal(identifyToolkit(['org.gnome.TextEditor'], 'libgtk-4.so'), 'gtk4', 'GTK4 client');
equal(identifyToolkit([]), 'other', 'unknown client');

runGeometryTests(equal);
const ff = session('firefox');
ff.text('');
ff.key('th');
ff.rect(100);
ff.text('t');
ff.text('t');
equal(ff.words.pendingTypedString, 'h', 'duplicate echo cannot acknowledge the next key');
ff.rect(110);
ff.text('th');
equal(ff.at(), [120, 90], 'Firefox pre-key rectangle');
ff.key('ank ');
ff.text('thank\u00a0');
equal(ff.words.hasPendingTypedChars, false, 'HTML space acknowledges Space');
equal(ff.words.getState().trailingSpace, true, 'contenteditable next-word trigger');
equal(ff.at(), [155, 90], 'several omitted cursor frames');
ff.rect(155);
equal(ff.at(), [155, 90], 'catch-up has no extra width');
ff.key('yo');
ff.text('thank y');
ff.rect(165);
ff.text('thank yo');
equal(ff.at(), [175, 90], 'normalizing a previous HTML space');
ff.caret.markExpectingResync();
equal(ff.at(), null, 'navigation cannot reuse a rectangle');
ff.rect(165);
ff.text('thank y');
ff.key('o');
ff.rect(165);
ff.text('thank yo');
equal(ff.at(), [175, 90], 'backspace and retyping');
ff.text('thank yo\n');
ff.key('t');
ff.rect(100, 120);
ff.text('t');
ff.key('h');
ff.rect(110, 120);
ff.text('th');
equal(ff.at(), [120, 120], 'Gecko resets paragraph offsets');
ff.rect(0, 0, 0);
equal(ff.at(), null, 'invalid rectangle immediately invalidates the anchor');

const gtk = session('gtk4');
gtk.text('🙂 old text');
gtk.rect(100);
gtk.key('a');
gtk.text('texta');
gtk.rect(110);
equal(gtk.words.hasPendingTypedChars, false, 'sliding Unicode buffer');
equal(gtk.at(), [110, 90], 'same-frame layout wins');
gtk.key('bc');
gtk.text('textab');
gtk.rect(110);
gtk.text('textabc');
equal(gtk.at(), [130, 90], 'duplicate rectangle is not movement');
gtk.rect(130);
equal(gtk.at(), [130, 90], 'coalesced layout');
gtk.key('d');
gtk.text('textabcd');
gtk.rect(22, 111);
equal(gtk.at(), [22, 111], 'wrap snaps to actual line');

const blink = session('chromium');
blink.text('t');
blink.rect(90);
blink.key('om');
blink.rect(110);
blink.text('tom');
equal(blink.at(), [110, 90], 'Chromium geometry before text');
blink.key('or');
blink.text('tomor');
blink.rect(130);
equal(blink.at(), [130, 90], 'Chromium text before geometry');
blink.text('tomor abcdefghijkl');
equal(blink.at(), null, 'large paste waits for geometry');
blink.rect(190, 130);
equal(blink.at(), [190, 130], 'paste resynchronizes');
blink.text('tomorrow', 5);
equal(blink.words.getState().isAtWordEnd, false, 'within word');
blink.text('tomorrow', 8, 3);
equal(blink.words.getState().hasSelection, true, 'selection');
equal(blink.words.canReplace('tomorrow'), false, 'no selection replacement');

const input = new WordTracker();
input.setSurrounding('thank\u202f', 6, 6);
equal(input.getState().trailingSpace, true, 'narrow no-break space');
input.expectCommit();
input.setSurrounding('thank ', 6, 6);
equal(input.awaitingCommit, true, 'stale pre-commit echo');
input.confirmInsertion('you ');
equal(input.getState().prevWords, ['thank', 'you'], 'geometric confirmation gives next context');
equal(input.canReplace('you '), false, 'position alone cannot authorize deletion');
input.setSurrounding('thank you\u00a0', 10, 10);
equal(input.canReplace('you '), true, 'verified IM undo');
input.dismissCurrent();
equal(input.isDismissed(), true, 'Escape survives duplicate cursor frames');
input.reset();
equal(input.isDismissed(), false, 'field reset clears dismissal');
equal(input.getState().prevWords, [], 'field reset clears context');

const frame = {x: 0, y: 32, width: 1080, height: 688};
const estimate = {x: 326, y: 217, width: 0, height: 28};
const wrapped = {offset: 19, glyph: [136, 218, 12, 27], field: [108, 165, 231, 256]};
const exact = resolveBrowserCaret(estimate, wrapped, 19, frame, frame, 1);
equal([exact.x, exact.y, exact.fieldRight], [148, 250, 339], 'Firefox soft wrap at final keystroke');
equal(resolveBrowserCaret(null, wrapped, 19, frame, frame, 1, exact), exact, 'same field after Wayland stalls');
equal(resolveBrowserCaret(null, wrapped, 19, frame, frame, 1), null, 'no cross-field guesses');
equal(resolveBrowserCaret(estimate, wrapped, 18, frame, frame, 1), estimate, 'late geometry ignored');
equal(resolveBrowserCaret(estimate, {...wrapped, glyph: [0, 0, 0, 0]}, 19, frame, frame, 1),
    estimate, 'missing metrics fallback');
const scaled = {...wrapped, glyph: wrapped.glyph.map(x => x * 2), field: wrapped.field.map(x => x * 2)};
equal(resolveBrowserCaret(estimate, scaled, 19, frame, frame, 2),
    {...exact, transform: {...exact.transform, factor: 2}}, 'scaled browser geometry');
equal(ghostPlacement(exact, caretBounds(exact, frame), 25, 0), {x: 149, y: 251, maxWidth: 190},
    'line-centered text inside editor');
equal(caretBounds({...estimate, y: 5}, frame), null, 'never pin above-window cursor to panel');
equal(caretBounds({...estimate, y: 704}, frame), null, 'never pin below-window cursor to bottom');
equal(caretBounds({...estimate, x: -40}, frame), null, 'reject wrong monitor');
equal(caretBounds({...estimate, x: -40}, {...frame, x: -1080}).right, 0, 'negative monitor origin');
equal(ghostPlacement({...estimate, x: 1078}, caretBounds(estimate, frame), 25, 0), null, 'no space');
equal(Boolean(isCaretRect({...estimate, x: NaN})), false, 'non-finite coordinate');

const data = GLib.build_filenamev([GLib.get_current_dir(), 'tylph', 'data']);
const predictor = new Predictor(data, {learnedPath: '/dev/null', language: 'en'});
const checker = new SpellChecker(predictor);
const short = predictor.predictCompletion('th');
equal(short.suffix, 'e', 'two-letter completion');
equal(short.spaceSafe, false, 'bare two-letter prefix needs explicit acceptance');
equal(predictor.predictCompletion('th', [], {minLength: 3}), null, 'configured minimum');
equal(predictor.predictCompletion('tomor').suffix, 'row', 'ordinary word completion');
equal(predictor.predictCompletion('tomor').spaceSafe, true, 'safe partial word');
equal(predictor.predictCompletion('the').spaceSafe, false, 'Space preserves a complete word');
equal(predictor.predictNextWord(['how', 'are']).word, 'you doing', 'next phrase');
equal(predictor.predictCompletion('yo', ['how', 'are']).suffix, 'u doing', 'partial phrase');
equal(predictor.predictNextWord(['hello']).word, 'world', 'greeting');
equal(predictor.predictNextWord(['zxqzz']), null, 'unknown context');
equal(checker.getAutocorrect('tomor'), null, 'no fuzzy correction of a prefix');
equal(checker.getAutocorrect('wrod').replacement, 'word', 'curated typo');
equal(checker.getAutocorrect('i', {autoCapitalizeI: true}).replacement, 'I', 'capitalization');
predictor.setLanguage('de_DE');
equal(predictor.predictNextWord(['guten']).word, 'Morgen', 'German next word');
equal(checker.getAutocorrect('wrod'), null, 'English typo table stays in English');
predictor.setLanguage('es');
equal(checker.getAutocorrect('gracais')?.replacement, 'gracias', 'Spanish typo');
equal(checker.getAutocorrect('wrod'), null, 'no English corrections in Spanish');
equal(checker.getAutocorrect('i', {autoCapitalizeI: true}), null, 'no English capitalization in Spanish');
predictor.setLanguage('fr');
equal(predictor.predictNextWord(['comment']).word, 'ça va', 'starter phrase');
equal(predictor.predictNextWord(["s'il"]).word, 'vous', 'French ASCII apostrophe context');
predictor.destroy();
testLanguages(equal, data);
testXwayland(equal);
await testXwaylandReads(equal);
testAppExclusions(equal);
testContinuation(equal);
print(`Passed ${checks} checks`);
