import Pango from 'gi://Pango';

function rgb(value) {
    if (typeof value !== 'string' || !/^\d{1,3},\d{1,3},\d{1,3}$/.test(value))
        return null;
    const channels = value.split(',').map(Number);
    return channels.every(channel => channel <= 255) ? channels : null;
}

export function editorStyle(attrs) {
    if (!attrs)
        return null;
    const family = attrs['family-name'];
    const size = Number(attrs.size);
    const weight = Number(attrs.weight);
    return {
        family: typeof family === 'string' && /^[\p{L}\p{M}\p{N} ._+-]{1,96}$/u.test(family)
            ? family : null,
        px: size >= 4 && size <= 120 ? Math.round(size * 96 / 72) : null,
        weight: Number.isInteger(weight) && weight >= 100 && weight <= 1000 ? weight : 400,
        italic: ['italic', 'oblique'].includes(attrs['font-style']),
        foreground: rgb(attrs['fg-color']),
        background: rgb(attrs['bg-color']),
    };
}

export function fontDescription(family, px, style = null) {
    const desc = new Pango.FontDescription();
    desc.set_family(style?.family ?? family);
    desc.set_absolute_size(px * Pango.SCALE);
    desc.set_weight(style?.weight ?? Pango.Weight.NORMAL);
    desc.set_style(style?.italic ? Pango.Style.ITALIC : Pango.Style.NORMAL);
    return desc;
}

export function fitFont(height, percent, style = null, measuredHeight = 0) {
    let px = height * 0.76;
    if (style?.px && measuredHeight > 0) {
        px = Math.abs(measuredHeight - height) <= 1
            ? style.px : style.px * height / measuredHeight;
        px = Math.max(height * 0.52, Math.min(height, px));
    }
    return Math.max(8, Math.min(144, Math.round(px * percent / 76)));
}

export function matchAdvance(px, actual, measured) {
    const ratio = actual / measured;
    if (actual < 28 || !Number.isFinite(ratio) || Math.abs(1 - ratio) > 0.1)
        return px;
    return Math.max(8, Math.min(144, Math.round(px * ratio * 2) / 2));
}
