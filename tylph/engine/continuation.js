export function advancePreview(previous, state, ch) {
    if (!previous || !state.isAtWordEnd || state.hasSelection ||
        previous.prefix !== state.currentWord || (previous.isNextWord && !state.trailingSpace) ||
        !/^\p{L}$/u.test(ch) || !previous.suffix.startsWith(ch))
        return null;

    const suffix = previous.suffix.slice(ch.length);
    if (!suffix || /^\p{M}/u.test(suffix))
        return null;
    return {
        prefix: state.currentWord + ch,
        suffix,
        fromNextWord: Boolean(previous.isNextWord || previous.fromNextWord),
    };
}

export function confirmsPreview(preview, state, pending, inserted) {
    if (state.hasSelection || state.currentWord !== preview.prefix || !pending)
        return false;
    if (inserted === '')
        return preview.native || state.isAtWordEnd;
    return Boolean(inserted && pending.startsWith(inserted) && state.isAtWordEnd);
}

export function partialNextWord(previous, prefix, allowPhrases) {
    if (!previous?.fromNextWord || previous.prefix !== prefix ||
        (!allowPhrases && previous.suffix.includes(' ')))
        return null;
    return {word: prefix + previous.suffix, suffix: previous.suffix, spaceSafe: false};
}

export function suggestionDelay(intervalMs, boundary) {
    const minimum = boundary ? 175 : 135;
    if (intervalMs >= 500)
        return minimum;
    return Math.max(minimum, Math.min(350, Math.round(intervalMs + 55)));
}
