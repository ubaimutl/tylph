import GLib from 'gi://GLib';
import {inputProfile} from './inputProfile.js';

const RECT_LEAD_US = 85_000;

export function isCaretRect(rect) {
    return rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
        rect.height >= 4 && rect.height <= 160 &&
        rect.width >= 0 && rect.width <= Math.max(12, rect.height) &&
        !(rect.x === 0 && rect.y === 0 && rect.width <= 1);
}

export class CaretTracker {
    constructor(measureWidthFn) {
        this._measure = measureWidthFn;
        this.reset();
    }

    reset(toolkit = 'other') {
        this._profile = inputProfile(toolkit);
        this._resetScale();
        this.markExpectingResync();
    }

    _resetScale() {
        this._widthScale = 1;
    }

    markExpectingResync() {
        this._lastRect = null;
        this._ahead = null;
        this._tail = '';
        this._stalled = false;
    }

    get settleMs() {
        return this._profile.settleMs;
    }

    get lastRawRect() {
        return this._lastRect;
    }

    get widthScale() {
        return this._widthScale;
    }

    onSurrounding(change, fontSizePx = 15, nowUs = GLib.get_monotonic_time()) {
        if (!change.changed || !this._lastRect)
            return;
        const ahead = this._ahead;
        this._ahead = null;
        const recent = ahead && nowUs - ahead.timeUs <= RECT_LEAD_US;
        const added = change.inserted;
        if (added === '')
            return;
        if (added === null || /[\r\n\t]/.test(added) ||
            Array.from(added).length > this._profile.maxLag) {
            if (!recent || ahead.preKey)
                this.markExpectingResync();
            else
                this._tail = '';
            return;
        }

        if (recent && ahead.wrapped)
            return;
        if (recent && !ahead.preKey && ahead.dx > 0) {
            this._tail = this._remaining(added, ahead.dx, fontSizePx);
        } else {
            this._tail += added;
        }
        if (Array.from(this._tail).length > this._profile.maxLag) {
            this._stalled = true;
            this._tail = '';
        }
    }

    onCursorLocation(rect, fontSizePx = 15, nowUs = GLib.get_monotonic_time(), typing = false) {
        if (!isCaretRect(rect)) {
            this.markExpectingResync();
            return false;
        }

        const prev = this._lastRect;
        const dx = prev ? rect.x - prev.x : 0;
        const sameLine = prev && Math.abs(rect.y - prev.y) <= 2 && rect.height === prev.height;
        const preKey = Boolean(this._profile.preKeyRect && typing);
        this._lastRect = {...rect};
        if (sameLine && dx === 0) {
            if (preKey)
                this._ahead = null;
            return true;
        }
        this._ahead = null;

        if (!sameLine || dx < 0 || this._stalled) {
            if (prev && prev.height !== rect.height)
                this._resetScale();
            const wrapped = this._profile.preferLayout && typing && !this._tail &&
                dx < 0 && rect.y > prev.y + 2;
            this._stalled = false;
            this._tail = '';
            this._ahead = {timeUs: nowUs, dx: 0, preKey, wrapped};
        } else if (this._tail) {
            this._tail = this._remaining(this._tail, dx, fontSizePx);
        } else {
            this._ahead = {timeUs: nowUs, dx, preKey};
        }
        return true;
    }

    _remaining(text, dx, fontSizePx) {
        const chars = Array.from(text);
        let consumed = chars.length;
        let bestError = Infinity;
        let width = 0;
        for (let k = chars.length; k >= 1; k--) {
            const raw = this._measure(chars.slice(0, k).join(''), fontSizePx);
            const error = Math.abs(dx - raw * this._widthScale);
            if (error < bestError) {
                bestError = error;
                consumed = k;
                width = raw;
            }
            if (k === chars.length && (this._profile.preferLayout || error <= Math.max(2, dx * 0.18)))
                break;
        }
        const observed = dx / width;
        if (width >= 6 && observed >= 0.72 && observed <= 1.38 && bestError <= Math.max(4, dx * 0.3)) {
            this._widthScale = this._widthScale * 0.8 + observed * 0.2;
        }
        return chars.slice(consumed).join('');
    }

    getEstimatedCaret(fontSizePx = 15) {
        if (!this._lastRect || this._stalled)
            return null;
        const offsetPx = this._tail
            ? Math.round(this._measure(this._tail, fontSizePx) * this._widthScale)
            : 0;
        return {
            ...this._lastRect,
            x: this._lastRect.x + offsetPx,
            unmeasuredChars: this._tail,
            offsetPx,
        };
    }
}
