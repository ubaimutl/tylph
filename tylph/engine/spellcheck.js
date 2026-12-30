const KEYBOARD_NEIGHBORS = new Map([
    ['q', 'wa'], ['w', 'qase'], ['e', 'wsdr'], ['r', 'edft'], ['t', 'rfgy'],
    ['y', 'tghu'], ['u', 'yhji'], ['i', 'ujko'], ['o', 'iklp'], ['p', 'ol'],
    ['a', 'qwsz'], ['s', 'qwedxz'], ['d', 'erfcxs'], ['f', 'rtgvcd'],
    ['g', 'tyhbvf'], ['h', 'yujnbg'], ['j', 'uikmnh'], ['k', 'iolmj'],
    ['l', 'opk'], ['z', 'asx'], ['x', 'zsdc'], ['c', 'xdfv'], ['v', 'cfgb'],
    ['b', 'vghn'], ['n', 'bhjm'], ['m', 'njk'],
]);

const SKIP_PATTERN = /[\d_/@\\:=+]/;
const WORD_CHARS_PATTERN = /^[\p{L}\p{M}'’\-]+$/u;

export function matchCase(source, target) {
    if (!source || !target)
        return target;
    if (target.startsWith("I'") || target === 'I')
        return source === source.toUpperCase() && source.length > 1 ? target.toUpperCase() : target;
    if (source.length > 1 && source === source.toUpperCase() && /[A-Z]/.test(source))
        return target.toUpperCase();
    const first = source[0];
    if (first === first.toUpperCase() && first !== first.toLowerCase())
        return target[0].toUpperCase() + target.slice(1);
    return target;
}

function isCamelCase(word) {
    if (word.length < 3)
        return false;
    const rest = word.slice(1);
    return /[a-z]/.test(rest) && /[A-Z]/.test(rest);
}

function isAllCapsAcronym(word) {
    return word.length >= 2 && word === word.toUpperCase() && /[A-Z]/.test(word);
}

export class SpellChecker {
    constructor(predictor) {
        this._predictor = predictor;
        this._sessionIgnored = new Set();
    }

    reset() {
        this._sessionIgnored.clear();
    }

    ignoreWordForSession(word) {
        if (word)
            this._sessionIgnored.add(word.toLowerCase());
    }

    getLiveCorrectionPreview(word, {isCommonPrefix = false} = {}) {
        if (!word || word.length < 3 || isCommonPrefix)
            return null;
        return this.getAutocorrect(word);
    }

    getAutocorrect(word, {autoCapitalizeI = false} = {}) {
        if (!word || SKIP_PATTERN.test(word) || !WORD_CHARS_PATTERN.test(word))
            return null;
        const lower = word.toLowerCase();
        if (this._sessionIgnored.has(lower) || isCamelCase(word))
            return null;
        const lang = this._predictor.language;
        if (lang === 'en' && autoCapitalizeI && word === 'i')
            return {replacement: 'I', source: 'capitalize'};
        const mapped = this._predictor.correctionFor(word);
        if (mapped)
            return {replacement: matchCase(word, mapped), source: 'curated'};

        if (!['en', 'de'].includes(lang))
            return null;
        if (word.length < 4 || word.length > 32 || isAllCapsAcronym(word) ||
            this._predictor.isKnownWord(word) || this._predictor.isCommonWordPrefix(word))
            return null;

        const candidates = new Set();
        const consider = candidate => {
            if (this._predictor.isFrequentWord(candidate))
                candidates.add(candidate);
        };
        const chars = Array.from(lower);
        for (let i = 0; i < chars.length; i++) {
            const left = chars.slice(0, i).join('');
            const right = chars.slice(i + 1).join('');
            const ch = chars[i];
            if (ch === chars[i - 1])
                consider(left + right);
            if (i + 1 < chars.length)
                consider(left + chars[i + 1] + ch + chars.slice(i + 2).join(''));
            if (chars.length >= 5) {
                consider(left + ch + ch + right);
                for (const neighbor of KEYBOARD_NEIGHBORS.get(ch) ?? '')
                    consider(left + neighbor + right);
            }
            if (candidates.size > 1)
                return null;
        }
        const [candidate] = candidates;
        return candidate ? {replacement: matchCase(word, candidate), source: 'spelling'} : null;
    }
}
