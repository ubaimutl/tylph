import Clutter from 'gi://Clutter';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {isCaretRect} from '../engine/caretTracker.js';
import {caretBounds, ghostPlacement} from '../engine/placement.js';
import {fitFont, fontDescription, matchAdvance} from '../engine/typography.js';

const SHELL_MAJOR = Number.parseInt(Config.PACKAGE_VERSION, 10);
const REVERT_PILL_MS = 3200;
const GHOST_FADE_MS = 90;

const MONOSPACE_APP_HINTS = [
    'org.gnome.texteditor',
    'gnome-text-editor',
    'org.gnome.gedit',
    'gedit',
    'mousepad',
    'kate',
    'geany',
    'sublime_text',
];

function boxOrientation(vertical) {
    return SHELL_MAJOR >= 48
        ? {orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL}
        : {vertical};
}

function parseSystemFont(fontName) {
    if (!fontName)
        return {family: 'Sans', px: 15};
    const match = fontName.match(/^(.*?)\s+(\d+(?:\.\d+)?)\s*$/);
    if (!match)
        return {family: fontName.trim() || 'Sans', px: 15};
    const pt = Number.parseFloat(match[2]);
    const px = Number.isFinite(pt) && pt > 0 ? Math.round(pt * (96 / 72)) : 15;
    return {family: match[1].trim() || 'Sans', px};
}

export class GhostOverlay {
    constructor(settings, onInvalidate) {
        this._settings = settings;
        this._onInvalidate = onInvalidate;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._darkMode = this._detectDarkMode();
        const initialFont = parseSystemFont(this._interfaceSettings.get_string('font-name'));
        const initialMono = parseSystemFont(this._interfaceSettings.get_string('monospace-font-name'));
        this._fontFamily = initialFont.family;
        this._systemFontPx = initialFont.px;
        this._monoFontFamily = initialMono.family;
        this._monoFontPx = initialMono.px;
        this._widthCache = new Map();

        this._colorSchemeId = this._interfaceSettings.connect('changed::color-scheme', () => {
            this._darkMode = this._detectDarkMode();
            this._applyTheme();
        });
        this._fontNameId = this._interfaceSettings.connect('changed::font-name', () => {
            const parsed = parseSystemFont(this._interfaceSettings.get_string('font-name'));
            this._fontFamily = parsed.family;
            this._systemFontPx = parsed.px;
            this._widthCache.clear();
        });
        this._monoFontNameId = this._interfaceSettings.connect('changed::monospace-font-name', () => {
            const parsed = parseSystemFont(this._interfaceSettings.get_string('monospace-font-name'));
            this._monoFontFamily = parsed.family;
            this._monoFontPx = parsed.px;
            this._widthCache.clear();
        });

        this._ghostBox = new St.BoxLayout({
            style_class: 'tylph-ghost-container',
            reactive: false,
            can_focus: false,
            visible: false,
            ...boxOrientation(false),
        });

        this._context = PangoCairo.FontMap.get_default().create_context();
        this._context.set_round_glyph_positions(false);
        this._layout = Pango.Layout.new(this._context);
        this._layout.set_single_paragraph_mode(true);
        this._ghostLabel = new St.DrawingArea({reactive: false, y_align: Clutter.ActorAlign.CENTER});
        this._ghostLabel.connect('repaint', area => {
            const cr = area.get_context();
            const [r, g, b] = this._color;
            cr.setSourceRGB(r / 255, g / 255, b / 255);
            PangoCairo.show_layout(cr, this._layout);
            cr.$dispose();
        });
        this._ghostBox.add_child(this._ghostLabel);

        this._tabHint = new St.Label({
            text: 'Space',
            style_class: 'tylph-tab-hint',
            reactive: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._ghostBox.add_child(this._tabHint);

        this._pill = new St.BoxLayout({
            style_class: 'tylph-pill',
            reactive: false,
            can_focus: false,
            visible: false,
            ...boxOrientation(false),
        });

        this._pillText = new St.Label({
            text: '',
            style_class: 'tylph-pill-text',
            reactive: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pill.add_child(this._pillText);

        this._pillBadge = new St.Label({
            text: '',
            style_class: 'tylph-pill-badge',
            reactive: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pill.add_child(this._pillBadge);

        this._nativeShades = Array.from({length: 2}, () => {
            const shade = new St.Widget({visible: false, reactive: false, can_focus: false});
            Main.layoutManager.uiGroup.add_child(shade);
            return shade;
        });
        Main.layoutManager.uiGroup.add_child(this._ghostBox);
        Main.layoutManager.uiGroup.add_child(this._pill);

        this._revertTimerId = 0;
        this._pillMode = null;
        this._focusWindow = null;
        this._windowSignalIds = [];

        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            this._trackFocusWindow(global.display.focus_window);
            this.hideAll();
        });
        this._overviewShowingId = Main.overview.connect('showing', () => this._onInvalidate());
        this._captureId = global.stage.connect('captured-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.SCROLL ||
                type === Clutter.EventType.TOUCH_BEGIN)
                this._onInvalidate();
            return Clutter.EVENT_PROPAGATE;
        });

        this._trackFocusWindow(global.display.focus_window);
        this._applyTheme();
    }

    _detectDarkMode() {
        return this._interfaceSettings.get_string('color-scheme') === 'prefer-dark';
    }

    _applyTheme() {
        const add = this._darkMode ? 'tylph-surface-dark' : 'tylph-surface-light';
        const rem = this._darkMode ? 'tylph-surface-light' : 'tylph-surface-dark';
        for (const actor of [this._tabHint, this._pill]) {
            actor.remove_style_class_name(rem);
            actor.add_style_class_name(add);
        }
    }

    _trackFocusWindow(win) {
        for (const id of this._windowSignalIds)
            this._focusWindow.disconnect(id);
        this._windowSignalIds = [];
        this._focusWindow = win ?? null;

        if (!this._focusWindow)
            return;

        this._windowSignalIds.push(
            this._focusWindow.connect('position-changed', () => this._onInvalidate()),
            this._focusWindow.connect('size-changed', () => this._onInvalidate()),
            this._focusWindow.connect('unmanaged', () => {
                this._trackFocusWindow(null);
                this._onInvalidate();
            }),
        );
    }

    _getWorkArea(rect) {
        const monitor = Main.layoutManager.monitors.find(m =>
            rect.x >= m.x && rect.x < m.x + m.width &&
            rect.y >= m.y && rect.y < m.y + m.height);
        return monitor ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : null;
    }

    _caretBounds(rect) {
        if (!isCaretRect(rect) || Main.overview.visible)
            return null;
        return caretBounds(rect, this._getWorkArea(rect), this._focusWindow?.get_frame_rect());
    }

    _isMonospaceFocusWindow() {
        const wm = (this._focusWindow?.get_wm_class?.() ?? '').toLowerCase();
        const gtkId = (this._focusWindow?.get_gtk_application_id?.() ?? '').toLowerCase();
        return MONOSPACE_APP_HINTS.some(h => wm.includes(h) || gtkId.includes(h));
    }

    _activeFontFamily() {
        return this._isMonospaceFocusWindow() ? this._monoFontFamily : this._fontFamily;
    }

    estimateFontSizePx(cursorRect, prefix = '') {
        if (!cursorRect || cursorRect.height <= 0)
            return this._systemFontPx;
        const fontScalePct = Math.max(55, Math.min(110, this._settings.get_int('font-scale-percent')));
        const {height, style, span} = cursorRect;
        const family = this._activeFontFamily();
        const px = style?.px ?? (this._isMonospaceFocusWindow() ? this._monoFontPx : this._systemFontPx);
        const key = [style?.family ?? family, px, style?.weight, style?.italic].join('|');
        if (this._fontMetrics?.key !== key) {
            const layout = Pango.Layout.new(this._context);
            layout.set_font_description(fontDescription(family, px, style));
            layout.set_text('Mg', -1);
            this._fontMetrics = {key, height: layout.get_pixel_size()[1]};
        }
        const measured = this._fontMetrics.height;
        const useFont = style?.px || Math.abs(height - measured) <= 1;
        const size = fitFont(height, fontScalePct, useFont ? {px} : null, measured);
        if (!span || !style?.family || Array.from(prefix).length < span.count)
            return size;
        const layout = Pango.Layout.new(this._context);
        const base = fitFont(height, 76, style, measured);
        layout.set_font_description(fontDescription(family, base, style));
        layout.set_text(Array.from(prefix).slice(-span.count).join(''), -1);
        const [width] = layout.get_size();
        return matchAdvance(size, span.width / cursorRect.transform.factor, width / Pango.SCALE);
    }

    fitsInline(suffix, caret, fontSizePx) {
        const width = this.measureTextWidth(suffix, fontSizePx, caret.style);
        return width + 1 <= caret.fieldRight - caret.x;
    }

    measureTextWidth(text, fontSizePx, style = null) {
        if (!text)
            return 0;
        const family = style?.family ?? this._activeFontFamily();
        const key = `${family}|${fontSizePx}|${style?.weight}|${style?.italic}|${text}`;
        if (this._widthCache.has(key))
            return this._widthCache.get(key);

        const layout = Pango.Layout.new(this._context);
        layout.set_font_description(fontDescription(family, fontSizePx, style));
        layout.set_text(text, -1);
        const [widthPx] = layout.get_pixel_size();

        if (this._widthCache.size > 1024)
            this._widthCache.clear();
        this._widthCache.set(key, widthPx);
        return widthPx;
    }

    _formatAcceptKeyLabel() {
        const key = this._settings.get_string('accept-key');
        if (key === 'right')
            return '→';
        if (key === 'tab')
            return 'Tab';
        return 'Space';
    }

    showGhost(suffix, caretRect, fontSizeOverridePx = null, hint = null) {
        const bounds = this._caretBounds(caretRect);
        if (!suffix || !bounds) {
            this.hideGhost();
            return false;
        }

        const opacityPct = Math.max(35, Math.min(100, this._settings.get_int('ghost-opacity')));
        const baselineOffset = this._settings.get_int('baseline-offset');
        const showHint = this._settings.get_boolean('show-tab-hint');
        const fontSizePx = fontSizeOverridePx ?? this.estimateFontSizePx(caretRect);

        const entering = !this._ghostBox.visible;
        const sameText = !entering && suffix === this._layout.get_text();
        this.dimNative(null);
        const fg = caretRect.style?.foreground;
        this._layout.set_text(suffix, -1);
        this._layout.set_width(-1);
        const opacity = fg ? opacityPct : Math.min(opacityPct * 1.65, 65 + opacityPct * 0.35);
        this._ghostLabel.opacity = Math.round((opacity / 100) * 255);
        this._color = fg ?? [134, 134, 139];
        this._layout.set_font_description(fontDescription(this._activeFontFamily(), fontSizePx, caretRect.style));
        let [width, height] = this._layout.get_pixel_size();
        let visible = suffix;
        const placement = ghostPlacement(caretRect, bounds, height, baselineOffset);
        if (!placement || !width) {
            this.hideGhost();
            return false;
        }

        while (width > placement.maxWidth && visible.lastIndexOf(' ') > 0) {
            visible = visible.slice(0, visible.lastIndexOf(' '));
            this._layout.set_text(visible, -1);
            [width] = this._layout.get_pixel_size();
        }
        if (width > placement.maxWidth) {
            this.hideGhost();
            return false;
        }
        this._ghostLabel.set_size(width, height);
        this._ghostLabel.queue_repaint();
        if (showHint) {
            this._tabHint.text = hint ?? this._formatAcceptKeyLabel();
            this._tabHint.show();
            const [, hintWidth] = this._tabHint.get_preferred_width(-1);
            const [, hintHeight] = this._tabHint.get_preferred_height(hintWidth);
            if (hintHeight > height || width + hintWidth + 6 > placement.maxWidth)
                this._tabHint.hide();
        } else {
            this._tabHint.hide();
        }
        const x = this._ghostBox.x;
        const keepX = sameText && this._ghostBox.y === placement.y &&
            Math.abs(x - placement.x) <= 1 && x >= caretRect.x && x + width <= bounds.right;
        this._ghostBox.set_position(keepX ? x : placement.x, placement.y);
        this._ghostBox.show();
        if (entering) {
            this._ghostBox.opacity = 150;
            this._ghostBox.ease({
                opacity: 255,
                duration: GHOST_FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
        return {suffix: visible, clipped: visible !== suffix};
    }

    advanceGhost(suffix) {
        if (!this._ghostBox.visible || this._layout.get_direction(0) !== Pango.Direction.LTR)
            return false;

        const [before] = this._layout.get_pixel_size();
        this._layout.set_text(suffix, -1);
        const [after] = this._layout.get_pixel_size();
        if (after <= 0 || before <= after)
            return false;
        this._ghostLabel.width = after;
        this._ghostLabel.queue_repaint();
        this._ghostBox.x += before - after;
        this._tabHint.hide();
        return true;
    }

    hideGhost() {
        this._ghostBox?.remove_transition('opacity');
        this._ghostBox?.hide();
        this.dimNative(null);
    }

    dimNative(caret) {
        const bounds = caret?.native && this._caretBounds(caret);
        const background = caret?.style?.background;
        const opacity = bounds ? this._settings.get_int('ghost-opacity') : 100;
        for (const [i, shade] of this._nativeShades.entries()) {
            const line = caret?.native?.[i];
            if (!line || !bounds || !background || opacity >= 100 ||
                line.x < bounds.left || line.x + line.width > bounds.right ||
                line.y < bounds.top || line.y + line.height > bounds.bottom) {
                shade.hide();
                continue;
            }
            const inset = line.y === caret.y && line.width > 2 ? 1 : 0;
            shade.set_style(`background-color: rgb(${background.join(',')});`);
            shade.opacity = Math.round(255 * (1 - opacity / 100));
            shade.set_position(line.x + inset, line.y);
            shade.set_size(line.width - inset, line.height);
            shade.show();
        }
    }

    showCorrectionPill(replacement, caretRect) {
        if (!replacement || !this.showCandidate(replacement, caretRect, 'Space', 'correct'))
            this.hidePillIfMode('correct');
    }

    showCandidate(replacement, caretRect, hint, mode = 'candidate') {
        if (!this._caretBounds(caretRect))
            return false;
        this._clearRevertTimer();
        this._pillMode = mode;
        this._pill.remove_style_class_name('tylph-pill-revert');
        this._pill.add_style_class_name('tylph-pill-correct');
        this._pillText.text = replacement;
        this._pillBadge.text = hint;
        this._pill.opacity = 255;
        this._positionPill(caretRect);
        return true;
    }

    showRevertPill(originalWord, caretRect) {
        if (!originalWord || !this._caretBounds(caretRect)) {
            this.hidePill();
            return;
        }
        this._clearRevertTimer();
        this._pillMode = 'revert';
        this._pill.remove_style_class_name('tylph-pill-correct');
        this._pill.add_style_class_name('tylph-pill-revert');
        this._pillText.text = `↩ ${originalWord}`;
        this._pillBadge.text = '⌫';
        this._pill.opacity = 255;
        this._positionPill(caretRect);

        this._revertTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REVERT_PILL_MS, () => {
            this._revertTimerId = 0;
            if (this._pillMode === 'revert')
                this.hidePill();
            return GLib.SOURCE_REMOVE;
        });
    }

    _positionPill(caretRect) {
        const area = this._getWorkArea(caretRect);
        this._pill.show();
        this._pill.ensure_style();

        const [, pillW] = this._pill.get_preferred_width(-1);
        const [, pillH] = this._pill.get_preferred_height(pillW);

        let x = caretRect.x;
        let y = caretRect.y + caretRect.height + 6;

        if (y + pillH > area.y + area.height - 6)
            y = caretRect.y - pillH - 6;

        x = Math.max(area.x + 8, Math.min(x, area.x + area.width - pillW - 8));
        y = Math.max(area.y + 8, Math.min(y, area.y + area.height - pillH - 8));
        this._pill.set_position(x, y);
    }

    hidePill() {
        this._clearRevertTimer();
        this._pillMode = null;
        this._pill?.hide();
    }

    hidePillIfMode(mode) {
        if (this._pillMode === mode)
            this.hidePill();
    }

    hideAll() {
        this.hideGhost();
        this.hidePill();
    }

    _clearRevertTimer() {
        if (this._revertTimerId) {
            GLib.Source.remove(this._revertTimerId);
            this._revertTimerId = 0;
        }
    }

    destroy() {
        this._clearRevertTimer();
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }
        if (this._overviewShowingId) {
            Main.overview.disconnect(this._overviewShowingId);
            this._overviewShowingId = 0;
        }
        if (this._captureId) {
            global.stage.disconnect(this._captureId);
            this._captureId = 0;
        }
        if (this._colorSchemeId) {
            this._interfaceSettings.disconnect(this._colorSchemeId);
            this._colorSchemeId = 0;
        }
        if (this._fontNameId) {
            this._interfaceSettings.disconnect(this._fontNameId);
            this._fontNameId = 0;
        }
        if (this._monoFontNameId) {
            this._interfaceSettings.disconnect(this._monoFontNameId);
            this._monoFontNameId = 0;
        }
        this._trackFocusWindow(null);
        for (const shade of this._nativeShades)
            shade.destroy();
        this._nativeShades = [];
        this._ghostBox?.destroy();
        this._pill?.destroy();
        this._ghostBox = null;
        this._pill = null;
    }
}
