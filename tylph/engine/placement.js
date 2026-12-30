export function caretBounds(caret, area, frame = null) {
    if (!area)
        return null;
    frame ??= area;
    const left = Math.max(area.x, frame.x, caret.fieldLeft ?? -Infinity);
    const top = Math.max(area.y, frame.y, caret.fieldTop ?? -Infinity);
    const right = Math.min(area.x + area.width, frame.x + frame.width, caret.fieldRight ?? Infinity);
    const bottom = Math.min(area.y + area.height, frame.y + frame.height, caret.fieldBottom ?? Infinity);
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
    if (maxWidth < 8 || y < bounds.top || y + height > bounds.bottom ||
        (caret.object && Math.abs(y + height / 2 - (caret.y + caret.height / 2)) > caret.height / 2))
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
        gx + gw > fx + fw || gy + gh > fy + fh)
        return estimate;

    let best = estimate;
    let error = Infinity;
    for (const factor of new Set([1, scale, Math.ceil(scale)])) {
        if (!factor || Math.abs(gh / factor - reference.height) > Math.max(5, reference.height * 0.4))
            continue;
        for (const origin of [buffer, frame]) {
            if (verified?.transform && (factor !== verified.transform.factor ||
                origin.x !== verified.transform.x || origin.y !== verified.transform.y))
                continue;
            const x = origin.x + Math.round((gx + gw) / factor);
            const y = origin.y + Math.round(gy / factor);
            const dx = x - reference.x;
            const dy = y - reference.y;
            const right = origin.x + Math.round((fx + fw) / factor);
            const left = origin.x + Math.round(fx / factor);
            const top = origin.y + Math.round(fy / factor);
            const bottom = origin.y + Math.round((fy + fh) / factor);
            const height = Math.min(bottom - y, Math.round(gh / factor));
            const sameLine = Math.abs(dy) <= Math.max(4, height * 0.25) && Math.abs(dx) <= height * 2;
            const growsUp = Math.abs(dy) <= height * 0.25 && reference.x >= right - 2 * height;
            const wrap = dx < 0 && (growsUp || (dy > height * 0.6 && dy < height * 3)) &&
                reference.x >= origin.x + fx / factor && reference.x <= right + height * 2;
            const sameField = verified && Math.abs(left - verified.fieldLeft) <= 2 &&
                Math.abs(y - verified.y) <= height * 3;
            if ((!sameLine && !wrap && !sameField) || x < frame.x || x >= frame.x + frame.width ||
                y < frame.y || y + height > frame.y + frame.height)
                continue;
            const distance = Math.abs(dx) + Math.abs(dy) + (verified && !sameField ? frame.width : 0);
            if (distance < error) {
                best = {
                    x, y, width: 0, height, offsetPx: 0,
                    fieldLeft: left, fieldTop: top, fieldRight: right, fieldBottom: bottom,
                    transform: {factor, x: origin.x, y: origin.y},
                };
                error = distance;
            }
        }
    }
    if (best !== estimate && offsets && !offsets.match(sample.object, offset, cursor, sample.stable, sample.rechecked))
        return estimate;
    return best;
}

export class ParagraphOffsets {
    match(object, offset, cursor, stable = false, rechecked = false) {
        if (offset <= 0 || !cursor)
            return false;
        const difference = offset - cursor;
        const prev = this._last;
        if (prev?.object === object && prev.confirmed &&
            prev.cursor !== cursor && prev.offset === offset)
            return false;
        const matches = prev?.object === object && prev.difference === difference;
        const confirmed = difference === 0 || (stable && (difference > 0 || rechecked)) ||
            (matches && (prev.confirmed || prev.cursor !== cursor));
        this._last = {object, difference, cursor, offset, confirmed};
        return confirmed;
    }
}

export function nativeRange(caret, glyph, first, last, length) {
    if (!caret || !glyph || !first || !last || length < 1 ||
        ![glyph, first, last].every(r => r.length === 4 && r.every(Number.isFinite) &&
            r[2] > 0 && r[3] > 0))
        return null;
    const scale = caret.transform?.factor ?? glyph[3] / caret.height;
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

export function nativeLines(caret, glyph, range, length) {
    const first = range[0];
    const last = range.at(-1);
    const single = nativeRange(caret, glyph, first, last, length);
    if (single)
        return [single];
    if (range.length !== length || !caret.transform)
        return null;

    const {factor, x, y} = caret.transform;
    const dy = last[1] - glyph[1];
    if (!Number.isFinite(dy) || dy < glyph[3] || dy > 3 * glyph[3])
        return null;

    const split = range.findIndex(r => r[1] === last[1]);
    const start = range[split];
    if (start[0] > glyph[0])
        return null;
    for (const [i, rect] of range.entries()) {
        const prev = range[i - 1];
        if (rect.length !== 4 || !rect.every(Number.isFinite) || rect[2] <= 0 ||
            rect[3] !== glyph[3] || rect[1] !== (i < split ? glyph[1] : last[1]) ||
            (prev && i !== split && Math.abs(rect[0] - prev[0] - prev[2]) > 2 * factor))
            return null;
    }

    const left = x + Math.round(start[0] / factor);
    const top = y + Math.round(start[1] / factor);
    const right = x + Math.round((last[0] + last[2]) / factor);
    const width = right - left;
    if (left < caret.fieldLeft || right > caret.fieldRight || top + caret.height > caret.fieldBottom ||
        width < 1 || width > (length - split) * caret.height * 1.5)
        return null;
    const second = {x: left, y: top, width, height: caret.height};
    if (!split)
        return [second];
    const line = nativeRange(caret, glyph, first, range[split - 1], split);
    return line ? [line, second] : null;
}

export function overlayAnchor(caret, toolkit, precise) {
    if (!caret || caret.object)
        return caret;
    if (precise && toolkit === 'firefox')
        return null;
    if (caret.unmeasuredChars && toolkit !== 'firefox')
        return null;
    if (Array.from(caret.unmeasuredChars ?? '').length > 1)
        return null;
    return caret;
}
