export function caretBounds(caret, area, frame = null) {
    if (!area)
        return null;
    frame ??= area;
    const left = Math.max(area.x, frame.x);
    const top = Math.max(area.y, frame.y);
    const right = Math.min(area.x + area.width, frame.x + frame.width, caret.fieldRight ?? Infinity);
    const bottom = Math.min(area.y + area.height, frame.y + frame.height);
    if (caret.x < left || caret.x >= right || caret.y < top || caret.y + caret.height > bottom)
        return null;
    return {left, top, right, bottom};
}

export function ghostPlacement(caret, bounds, height, baselineOffset) {
    if (!bounds || !Number.isFinite(height) || height <= 0)
        return null;
    const x = caret.x + (caret.object ? 0 : Math.max(1, caret.width));
    const y = caret.y + Math.round((caret.height - height) / 2) + baselineOffset;
    const maxWidth = bounds.right - x;
    if (maxWidth < 8 || y < bounds.top || y + height > bounds.bottom)
        return null;
    return {x, y, maxWidth};
}

export function resolveBrowserCaret(estimate, sample, cursor, buffer, frame, scale,
    verified = null, offsets = null) {
    const {offset, glyph, field} = sample;
    const reference = estimate ?? verified;
    if ((!offsets && offset !== cursor) || !reference || !Array.isArray(glyph) || !Array.isArray(field) ||
        glyph.length !== 4 || field.length !== 4 || ![...glyph, ...field].every(Number.isFinite))
        return estimate;
    const [gx, gy, gw, gh] = glyph;
    const [fx, fy, fw, fh] = field;
    if (gw <= 0 || gh <= 0 || gw > 2 * gh || gx < fx || gy < fy ||
        gx + gw > fx + fw + 1 || gy + gh > fy + fh + 1)
        return estimate;

    let best = estimate;
    let error = Infinity;
    for (const factor of new Set([1, scale, Math.ceil(scale)])) {
        if (!factor || Math.abs(gh / factor - reference.height) > Math.max(4, reference.height * 0.25))
            continue;
        for (const origin of [buffer, frame]) {
            const x = origin.x + Math.round((gx + gw) / factor);
            const y = origin.y + Math.round(gy / factor);
            const dx = x - reference.x;
            const dy = y - reference.y;
            const right = origin.x + Math.round((fx + fw) / factor);
            const height = Math.round(gh / factor);
            const sameLine = Math.abs(dy) <= Math.max(4, height * 0.25) && Math.abs(dx) <= height * 2;
            const growsUp = Math.abs(dy) <= height * 0.25 && reference.x >= right - 2 * height;
            const wrap = dx < 0 && (growsUp || (dy > height * 0.6 && dy < height * 3)) &&
                reference.x >= origin.x + fx / factor && reference.x <= right + height * 2;
            const sameField = verified && right === verified.fieldRight && Math.abs(y - verified.y) <= height * 3;
            if ((!sameLine && !wrap && !sameField) || x < frame.x || x >= frame.x + frame.width ||
                y < frame.y || y + height > frame.y + frame.height)
                continue;
            const distance = Math.abs(dx) + Math.abs(dy) + (verified && !sameField ? frame.width : 0);
            if (distance < error) {
                best = {x, y, width: 0, height, fieldRight: right, offsetPx: 0};
                error = distance;
            }
        }
    }
    if (best !== estimate && offsets && !offsets.match(sample.object, offset, cursor, sample.stable))
        return estimate;
    return best;
}

export class ParagraphOffsets {
    match(object, offset, cursor, stable = false) {
        const difference = offset - cursor;
        if (difference < 0 || !cursor)
            return false;
        const prev = this._last;
        const confirmed = stable || difference === 0 || (prev?.object === object &&
            prev.difference === difference && (prev.confirmed || prev.cursor !== cursor));
        this._last = {object, difference, cursor, confirmed};
        return confirmed;
    }
}

export function nativeRange(caret, glyph, first, last, length) {
    if (!caret || !glyph || !first || !last || length < 1 ||
        ![glyph, first, last].every(r => r.length === 4 && r.every(Number.isFinite) &&
            r[2] > 0 && r[3] > 0))
        return null;
    const scale = glyph[3] / caret.height;
    const gap = first[0] - glyph[0] - glyph[2];
    const width = Math.round((last[0] + last[2] - first[0]) / scale);
    if (Math.abs(gap) > 2 * scale || last[0] < first[0] ||
        [first, last].some(r => Math.abs(r[1] - glyph[1]) > scale ||
            Math.abs(r[3] - glyph[3]) > scale) ||
        width < 1 || width > length * caret.height * 1.5 ||
        caret.x + width > caret.fieldRight + 1)
        return null;
    return {x: caret.x, y: caret.y, width, height: caret.height};
}
