import {advancePreview, confirmsPreview, partialNextWord, suggestionDelay} from '../tylph/engine/continuation.js';
import {WordTracker} from '../tylph/engine/wordTracker.js';

export function testContinuation(equal) {
    equal(suggestionDelay(Infinity, false), 135, 'first edit after a pause');
    equal(suggestionDelay(70, true), 175, 'give the next word time to start');
    equal(suggestionDelay(200, false), 255, 'avoid starting a preedit between steady keys');
    equal(suggestionDelay(310, false), 350, 'bounded wait between slow keys');
    equal(suggestionDelay(550, false), 135, 'a long pause resets the typing rhythm');
    const words = new WordTracker();
    const type = ch => {
        words.recordPendingTypedChar(ch);
        words.appendFallbackText(ch);
    };
    const live = () => words.getState({includePending: true});
    const acknowledge = (preview, text, cursor = text.length, anchor = cursor) => {
        const pending = words.pendingTypedString;
        const {inserted} = words.setSurrounding(text, cursor, anchor);
        return confirmsPreview(preview, live(), pending, inserted);
    };

    words.setSurrounding('tom', 3, 3);
    const original = {prefix: 'tom', suffix: 'orrow', word: 'tomorrow', spaceSafe: true, shownAtUs: 1};
    const first = advancePreview(original, live(), 'o');
    equal(first, {prefix: 'tomo', suffix: 'rrow', fromNextWord: false}, 'display-only remainder has no acceptance state');
    equal(advancePreview(original, live(), 'z'), null, 'different letter hides immediately');
    equal(advancePreview(original, {...live(), hasSelection: true}, 'o'), null, 'selection cancels preview');
    equal(advancePreview(original, {...live(), isAtWordEnd: false}, 'o'), null, 'no preview within a word');
    equal(advancePreview({...original, suffix: 'o'}, live(), 'o'), null, 'last letter ends the prediction');
    equal(advancePreview({...original, suffix: 'o\u0308r'}, live(), 'o'), null, 'do not split a combining sequence');
    equal(advancePreview({...original, suffix: '𐐀b'}, live(), '𐐀').suffix, 'b', 'supplementary letter consumed once');
    type('o');
    const second = advancePreview(first, live(), 'r');
    type('r');
    equal(second.suffix, 'row', 'fast typing trims the remaining letters');
    equal(acknowledge(second, 'tomo'), true, 'partial confirmation preserves the matching preview');
    equal(words.hasPendingTypedChars, true, 'partial confirmation cannot authorize acceptance');
    equal(acknowledge(second, 'tomor'), true, 'last confirmation matches');
    equal(words.hasPendingTypedChars, false, 'all matching letters confirmed');
    equal(advancePreview(original, live(), 'o'), null, 'obsolete prefix never reused');
    equal(partialNextWord(second, 'tomor', true), null, 'ordinary completions still require the minimum');
    type('r');
    equal(acknowledge(advancePreview(second, words.getState(), 'r'), 'tomorz'), false, 'replacement cancels the preview');

    words.setSurrounding('how are ', 8, 8);
    const phrase = {prefix: '', suffix: 'you doing', isNextWord: true};
    equal(advancePreview(phrase, {...live(), trailingSpace: false}, 'y'), null, 'next word needs its boundary');
    const next = advancePreview(phrase, live(), 'y');
    type('y');
    equal(acknowledge({...next, native: true}, 'how are you doing', 8), true, 'old Firefox preedit echo');
    equal(words.hasPendingTypedChars, true, 'preedit echo cannot confirm an edit');
    equal(acknowledge(next, 'how are y'), true, 'first letter of phrase acknowledged');
    equal(partialNextWord(next, 'y', true), {word: 'you doing', suffix: 'ou doing', spaceSafe: false},
        'preserve an existing phrase below the minimum without Space acceptance');
    equal(partialNextWord(next, 'y', false), null, 'respect disabling phrases');
    equal(partialNextWord(next, 'u', true), null, 'a changed prefix ends the phrase');
    type('o');
    words.dismissCurrent(live());
    words.setSurrounding('how are yo', 10, 10);
    equal(words.isDismissed(), true, 'Escape during a preview survives the edit confirmation');

    for (const coalesced of [false, true]) {
        words.reset();
        words.setSurrounding('tomor', 5, 5);
        words.expectCommit();
        words.confirmInsertion('row ');
        const morning = advancePreview({prefix: '', suffix: 'morning', isNextWord: true}, live(), 'm');
        morning.native = true;
        type('m');
        if (!coalesced) {
            equal(acknowledge(morning, 'tomorrow\u00a0morning', 9), true, 'late IM commit includes old native preedit');
            equal(words.pendingTypedString, 'm', 'old commit cannot consume a new keystroke');
            equal(acknowledge(morning, 'tomorrow ', 9), true, 'composition removal preserves the pending m');
        }
        equal(acknowledge(morning, 'tomorrow m'), true, 'match the edit after a previously verified commit');
        equal(words.hasPendingTypedChars, false, 'new key confirmed exactly once');
        equal(partialNextWord(morning, live().currentWord, true).suffix, 'orning', 'no duplicate initial in morning');
    }
}
