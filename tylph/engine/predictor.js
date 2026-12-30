import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {BUNDLED, dictionaries, languageCode, mainLanguage, packFile, parseWords} from './languages.js';

function readJsonFile(path) {
    try {
        const file = Gio.File.new_for_path(path);
        const [ok, bytes] = file.load_contents(null);
        if (!ok)
            return null;
        return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch {
        return null;
    }
}

function applyPrefixCase(prefix, target, lang) {
    if (!prefix || !target)
        return target;
    if (target.startsWith("I'") || target === 'I')
        return prefix.length > 1 && prefix === prefix.toUpperCase() ? target.toLocaleUpperCase(lang) : target;
    if (prefix.length > 1 && prefix === prefix.toUpperCase() && /[A-Z]/.test(prefix))
        return target.toLocaleUpperCase(lang);
    const first = prefix[0];
    if (first === first.toUpperCase() && first !== first.toLowerCase())
        return target[0].toLocaleUpperCase(lang) + target.slice(1);
    return target;
}

function mostFrequent(counts) {
    let best = null;
    for (const [word, count] of Object.entries(counts ?? {})) {
        if (count > (best?.count ?? 1))
            best = {word, count};
    }
    return best;
}

function recordContext(table, context, word) {
    if (!table.has(context)) {
        if (table.size >= MAX_PERSONAL_CONTEXTS)
            table.delete(table.keys().next().value);
        table.set(context, Object.create(null));
    }
    const counts = table.get(context);
    counts[word] = (counts[word] ?? 0) + 1;
}

const MAX_PERSONAL_WORDS = 2500;
const MAX_PERSONAL_CONTEXTS = 1500;
const COMMON_PREFIX_RANK_CUTOFF = 4500;
const SAVE_DEBOUNCE_MS = 2500;

export class Predictor {
    constructor(dataDir, {language = mainLanguage(), learnedPath = null} = {}) {
        this._dataDir = dataDir;
        this._learnedPath = learnedPath ?? `${GLib.get_user_data_dir()}/tylph/learned.json`;
        this._lang = null;
        this._dictionaries = dictionaries();
        this._saveTimerId = 0;
        this._history = new Map();
        const saved = readJsonFile(this._learnedPath);
        if (saved?.languages)
            this._history = new Map(Object.entries(saved.languages));
        else if (saved)
            this._history.set('en', saved);
        this._indexId = 0;
        this.setLanguage(language);
    }

    setLanguage(locale, reload = false) {
        const lang = languageCode(locale);
        if (!lang || (lang === this._lang && !reload))
            return;
        this._cancelDictionary();
        if (this._lang)
            this._remember();
        this._lang = lang;
        this._personalWords = new Map();
        this._personalBigrams = new Map();
        this._personalTrigrams = new Map();
        this._loadLearned(this._history.get(lang));

        const model = BUNDLED.includes(lang) ? readJsonFile(`${this._dataDir}/${lang}.json`) : null;
        this._bigrams = new Map(Object.entries(model?.bi ?? {}));
        this._trigrams = new Map(Object.entries(model?.tri ?? {}));
        this._phrases = new Map(Object.entries(model?.phrases ?? {}));
        this._typos = new Map(Object.entries(model?.typos ?? {}));
        this._words = new Map();
        this._prefixes = new Map();
        this._initials = new Map();
        this._addWords(model?.words ?? [], true);

        const pack = packFile(lang);
        const files = [];
        if (pack?.query_exists(null))
            files.push({file: pack, ranked: true});
        const dictionary = this._dictionaries.get(lang);
        if (dictionary)
            files.push({file: dictionary, ranked: false});
        this._loadDictionary(files);
    }

    _addWords(words, ranked) {
        for (const word of words) {
            if (word.length < 2)
                continue;
            const lower = this._lower(word);
            if (this._words.has(lower))
                continue;
            const pair = lower.slice(0, 2);
            if (!this._prefixes.has(pair))
                this._prefixes.set(pair, []);
            this._prefixes.get(pair).push(lower);
            if (!this._initials.has(lower[0]))
                this._initials.set(lower[0], lower);
            this._words.set(lower, {word, rank: ranked ? this._words.size : Infinity});
        }
    }

    _cancelDictionary() {
        this._reading?.cancel();
        this._reading = null;
        if (this._indexId) {
            GLib.Source.remove(this._indexId);
            this._indexId = 0;
        }
    }

    _loadDictionary(files) {
        if (!files.length)
            return;
        const {file, ranked} = files.shift();
        const cancel = new Gio.Cancellable();
        this._reading = cancel;
        file.load_contents_async(cancel, (source, result) => {
            if (cancel.is_cancelled())
                return;
            this._reading = null;
            let lines;
            try {
                const [, bytes] = source.load_contents_finish(result);
                if (bytes.length <= 8000000)
                    lines = new TextDecoder('utf-8', {fatal: true}).decode(bytes).split('\n');
            } catch {}
            if (!lines) {
                this._loadDictionary(files);
                return;
            }
            const limit = Math.min(lines.length, ranked ? 50000 : 120000);
            let index = 0;
            this._indexId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                const end = Math.min(index + 500, limit);
                this._addWords(parseWords(lines.slice(index, end)), ranked);
                index = end;
                if (index < limit)
                    return GLib.SOURCE_CONTINUE;
                this._indexId = 0;
                this._loadDictionary(files);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _lower(word) {
        return this._lang === 'tr' ? word.toLocaleLowerCase('tr') : word.toLowerCase();
    }

    _previousWords(words) {
        if (typeof words === 'string')
            words = [words];
        return (words ?? []).filter(Boolean).map(word => this._lower(word));
    }

    _completion(prefix) {
        const match = prefix.length === 1 ? this._initials.get(prefix) :
            this._prefixes.get(prefix.slice(0, 2))?.find(key => key.length > prefix.length && key.startsWith(prefix));
        return this._words.get(match);
    }

    get language() {
        return this._lang;
    }

    correctionFor(word) {
        return this._typos.get(this._lower(word));
    }

    isFrequentWord(word) {
        return this._words.get(this._lower(word))?.rank < COMMON_PREFIX_RANK_CUTOFF;
    }

    isKnownWord(word) {
        if (!word)
            return false;
        const lower = this._lower(word);
        return this._words.has(lower) || this._personalWords.has(lower);
    }

    isCommonWordPrefix(word) {
        return word?.length >= 2 && this._completion(this._lower(word))?.rank < COMMON_PREFIX_RANK_CUTOFF;
    }

    _getContextKeys(prevList) {
        const len = prevList.length;
        return {
            ctx3: len >= 3 ? `${prevList[len - 3]} ${prevList[len - 2]} ${prevList[len - 1]}` : null,
            ctx2: len >= 2 ? `${prevList[len - 2]} ${prevList[len - 1]}` : null,
            ctx1: len >= 1 ? prevList[len - 1] : null,
        };
    }

    predictCompletion(prefix, prevWords = null, {
        minLength = 2,
        allowPhrases = true,
    } = {}) {
        if (!prefix || Array.from(prefix).length < minLength)
            return null;
        if (!/^[\p{L}\p{M}'’-]+$/u.test(prefix))
            return null;

        const prefixLower = this._lower(prefix);
        const prevList = this._previousWords(prevWords);
        const {ctx3, ctx2, ctx1} = this._getContextKeys(prevList);

        const isAnyValidWord = this.isKnownWord(prefix);

        let best = null;
        const addCandidate = (display, score, fromContext = false) => {
            if (!display || (best && best.score >= score))
                return;
            const lower = this._lower(display);
            if (lower.startsWith(prefixLower) && lower.length > prefixLower.length)
                best = {word: display, score, fromContext};
        };

        for (const [word, count] of Object.entries(this._personalTrigrams.get(ctx2) ?? {})) {
            if (count >= 2)
                addCandidate(word, 19500 + Math.min(count, 200) * 30, true);
        }
        if (allowPhrases) {
            addCandidate(this._phrases.get(ctx3), 18500, true);
            addCandidate(this._phrases.get(ctx2), 17000, true);
            addCandidate(this._phrases.get(ctx1), 13000, true);
        }

        this._trigrams.get(ctx3)?.forEach((w, i) => addCandidate(w, 15500 - i * 120, true));
        this._trigrams.get(ctx2)?.forEach((w, i) => addCandidate(w, 13000 - i * 120, true));
        for (const [word, count] of Object.entries(this._personalBigrams.get(ctx1) ?? {})) {
            if (count >= 2)
                addCandidate(word, 9500 + Math.min(count, 200) * 20, true);
        }
        this._bigrams.get(ctx1)?.forEach((w, i) => addCandidate(w, 8000 - i * 100, true));

        for (const [wordLower, entry] of this._personalWords.entries()) {
            const isCorpusWord = this._words.has(wordLower);
            if (!isCorpusWord && entry.count < 2)
                continue;
            if (wordLower.startsWith(prefixLower) && wordLower.length > prefixLower.length)
                addCandidate(entry.display ?? wordLower, 3000 + Math.min(entry.count, 500) * 6, false);
        }

        const match = this._completion(prefixLower);
        if (match) {
            const score = Number.isFinite(match.rank)
                ? Math.max(100, Math.round(2600 - Math.log2(match.rank + 2) * 165)) : 50;
            addCandidate(match.word, score);
        }

        if (!best)
            return null;

        const cased = applyPrefixCase(prefix, best.word, this._lang);
        const suffix = cased.slice(prefix.length);
        if (!suffix)
            return null;

        return {
            word: cased,
            suffix,
            score: best.score,
            spaceSafe: !isAnyValidWord && (prefix.length >= 3 || best.fromContext),
            fromContext: best.fromContext,
        };
    }

    predictNextWord(prevWords, {isSentenceStart = false, allowPhrases = true} = {}) {
        const prevList = this._previousWords(prevWords);
        if (prevList.length === 0)
            return null;

        const {ctx3, ctx2, ctx1} = this._getContextKeys(prevList);
        const pair = mostFrequent(this._personalTrigrams.get(ctx2));
        const phrase = allowPhrases && (this._phrases.get(ctx3) ||
            this._phrases.get(ctx2) || this._phrases.get(ctx1));
        const next = this._trigrams.get(ctx3)?.[0] ?? this._trigrams.get(ctx2)?.[0];
        let chosen = pair?.word || phrase || next ||
            mostFrequent(this._personalBigrams.get(ctx1))?.word || this._bigrams.get(ctx1)?.[0];
        if (!chosen)
            return null;

        if (isSentenceStart && chosen.length > 0)
            chosen = chosen[0].toLocaleUpperCase(this._lang) + chosen.slice(1);

        return {
            word: chosen,
            suffix: chosen,
            spaceSafe: true,
        };
    }

    recordCommittedWord(word, prevWords = null) {
        if (!word || word.length < 2 || word.length > 32)
            return;
        if (word.includes(' ')) {
            let rolling = this._previousWords(prevWords);
            for (const part of word.split(/\s+/)) {
                this.recordCommittedWord(part, rolling);
                rolling = [...rolling.slice(-2), this._lower(part)];
            }
            return;
        }
        if (!/^[\p{L}\p{M}'’-]+$/u.test(word))
            return;

        const lower = this._lower(word);
        const existing = this._personalWords.get(lower);
        if (existing) {
            existing.count += 1;
        } else {
            if (this._personalWords.size >= MAX_PERSONAL_WORDS) {
                let victimKey = null;
                let victimCount = Infinity;
                for (const [k, v] of this._personalWords.entries()) {
                    if (v.count < victimCount) {
                        victimCount = v.count;
                        victimKey = k;
                    }
                }
                if (victimKey)
                    this._personalWords.delete(victimKey);
            }
            this._personalWords.set(lower, {count: 1, display: word});
        }

        const {ctx1, ctx2} = this._getContextKeys(this._previousWords(prevWords));
        if (ctx1 && /^[\p{L}\p{M}'’-]+$/u.test(ctx1)) {
            recordContext(this._personalBigrams, ctx1, lower);
            if (ctx2 && /^[\p{L}\p{M}'’-]+ [\p{L}\p{M}'’-]+$/u.test(ctx2))
                recordContext(this._personalTrigrams, ctx2, lower);
        }
        this._scheduleSave();
    }

    clearLearned() {
        this._history.clear();
        this._personalWords.clear();
        this._personalBigrams.clear();
        this._personalTrigrams.clear();
        if (this._saveTimerId) {
            GLib.Source.remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
        try {
            const file = Gio.File.new_for_path(this._learnedPath);
            if (file.query_exists(null))
                file.delete(null);
        } catch {
            console.warn('Tylph could not remove local learning data');
        }
    }

    _remember() {
        this._history.set(this._lang, {
            words: Object.fromEntries(this._personalWords),
            bigrams: Object.fromEntries(this._personalBigrams),
            trigrams: Object.fromEntries(this._personalTrigrams),
        });
    }

    _loadLearned(data) {
        if (!data || typeof data !== 'object')
            return;
        if (data.words && typeof data.words === 'object') {
            for (const [lower, val] of Object.entries(data.words)) {
                if (typeof val === 'number')
                    this._personalWords.set(lower, {count: val, display: lower});
                else if (val && typeof val.count === 'number')
                    this._personalWords.set(lower, {count: val.count, display: val.display ?? lower});
            }
        }
        if (data.bigrams && typeof data.bigrams === 'object') {
            for (const [prev, map] of Object.entries(data.bigrams)) {
                if (map && typeof map === 'object')
                    this._personalBigrams.set(prev, Object.assign(Object.create(null), map));
            }
        }
        if (data.trigrams && typeof data.trigrams === 'object') {
            for (const [ctx, map] of Object.entries(data.trigrams)) {
                if (map && typeof map === 'object')
                    this._personalTrigrams.set(ctx, Object.assign(Object.create(null), map));
            }
        }
    }

    _scheduleSave() {
        if (this._saveTimerId)
            return;
        this._saveTimerId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DEBOUNCE_MS, () => {
            this._saveTimerId = 0;
            this.flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    flush() {
        if (this._saveTimerId) {
            GLib.Source.remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
        try {
            const file = Gio.File.new_for_path(this._learnedPath);
            const parent = file.get_parent();
            if (parent && !parent.query_exists(null))
                parent.make_directory_with_parents(null);

            this._remember();
            file.replace_contents(
                new TextEncoder('utf-8').encode(JSON.stringify({languages: Object.fromEntries(this._history)})),
                null,
                false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
                null,
            );
        } catch {
            console.warn('Tylph could not save local learning data');
        }
    }

    destroy() {
        this._cancelDictionary();
        if (this._saveTimerId)
            this.flush();
    }
}
