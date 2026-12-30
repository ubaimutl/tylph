import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {nativeLines, ParagraphOffsets, resolveBrowserCaret} from '../engine/placement.js';
import {editorStyle} from '../engine/typography.js';

const REGISTRY = 'org.a11y.atspi.Registry';
const REGISTRY_PATH = '/org/a11y/atspi/registry';
const EVENT = 'Object:TextCaretMoved';
const WINDOW_COORDS = 1;
const LAYOUT_DELAYS = [80, 190];

function call(bus, name, path, iface, method, params, cancellable, timeout = 150) {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, params, null, Gio.DBusCallFlags.NONE,
            timeout, cancellable, (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deepUnpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function connect(address, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.DBusConnection.new_for_address(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            null, cancellable, (_source, result) => {
                try {
                    resolve(Gio.DBusConnection.new_for_address_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
    });
}

export class BrowserCaret {
    constructor(onUpdate, nativeLength, prefixLength, log) {
        this._onUpdate = onUpdate;
        this._nativeLength = nativeLength;
        this._prefixLength = prefixLength;
        this._log = log;
        this._pid = 0;
        this._revision = 0;
        this.invalidate();
    }

    invalidate(typing = false) {
        this._cancelRefresh();
        this._revision++;
        this._typing = typing;
        this._sample = null;
        if (!typing) {
            this._target = null;
            this._verified = null;
            this._offsets = new ParagraphOffsets();
        }
    }

    focus(pid) {
        if (pid === this._pid)
            return;
        this.stop();
        if (pid <= 0)
            return;
        this._pid = pid;
        const cancel = new Gio.Cancellable();
        this._cancellable = cancel;
        this._listen(cancel).catch(() => {
            if (!cancel.is_cancelled()) {
                this._log('Browser geometry unavailable');
                this.stop();
            }
        });
    }

    async _listen(cancel) {
        const [address] = await call(Gio.DBus.session, 'org.a11y.Bus', '/org/a11y/bus',
            'org.a11y.Bus', 'GetAddress', null, cancel, 1500);
        const bus = await connect(address, cancel);
        if (cancel.is_cancelled()) {
            bus.close(null, null);
            return;
        }
        this._bus = bus;
        this._subscription = bus.signal_subscribe(null, 'org.a11y.atspi.Event.Object',
            'TextCaretMoved', null, null, Gio.DBusSignalFlags.NONE,
            (_bus, sender, path, _iface, _signal, args) => {
                if (!this._typing || cancel.is_cancelled())
                    return;
                const offset = args.get_child_value(1).get_int32();
                if (offset > 0 || (sender === this._sender && path === this._target?.path))
                    this._measure(bus, sender, path, offset, cancel);
            });
        await call(bus, REGISTRY, REGISTRY_PATH, REGISTRY, 'RegisterEvent',
            new GLib.Variant('(sass)', [EVENT, [], '']), cancel, 1500);
    }

    _cancelRefresh() {
        if (this._refreshId) {
            GLib.Source.remove(this._refreshId);
            this._refreshId = 0;
        }
    }

    refresh(delay = 24, pass = 1) {
        if (!this._target || !this._typing)
            return;
        this._cancelRefresh();
        const {sender, path} = this._target;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._refreshId = 0;
            this._measure(this._bus, sender, path, null, this._cancellable, pass);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _measure(bus, sender, path, offset, cancel, pass = 0) {
        const revision = this._revision;
        if (sender !== this._sender) {
            const [pid] = await call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'GetConnectionUnixProcessID',
                new GLib.Variant('(s)', [sender]), cancel).catch(() => []);
            if (pid !== this._pid || revision !== this._revision)
                return;
            this._sender = sender;
        }

        this._cancelRefresh();
        this._target = {sender, path};
        const object = sender + path;
        if (object !== this._sample?.object || (offset !== null && offset !== this._sample.offset))
            this._sample = null;
        const request = ++this._revision;
        const sample = await this._read(bus, sender, path, offset, cancel);
        if (request !== this._revision)
            return;
        if (pass < LAYOUT_DELAYS.length)
            this.refresh(LAYOUT_DELAYS[pass], pass + 1);
        this._sample = sample && {...sample, object, rechecked: pass > 0};
        this._onUpdate();
    }

    async _read(bus, sender, path, offset, cancel) {
        const revision = this._revision;
        const property = name => call(bus, sender, path, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.a11y.atspi.Text', name]), cancel)
            .then(([value]) => value.unpack());
        if (offset === null)
            offset = await property('CaretOffset').catch(() => 0);
        if (offset <= 0 || revision !== this._revision)
            return null;

        const character = index => call(bus, sender, path, 'org.a11y.atspi.Text',
            'GetCharacterExtents', new GLib.Variant('(iu)', [index, WINDOW_COORDS]), cancel);
        const length = this._nativeLength();
        const count = Math.min(offset, this._prefixLength(), 8);
        const result = await Promise.all([
            character(offset - 1),
            call(bus, sender, path, 'org.a11y.atspi.Component', 'GetExtents',
                new GLib.Variant('(u)', [WINDOW_COORDS]), cancel),
            call(bus, sender, path, 'org.a11y.atspi.Text', 'GetAttributeRun',
                new GLib.Variant('(ib)', [offset - 1, true]), cancel).catch(() => null),
            length ? Promise.all([character(offset), character(offset + length - 1)])
                .catch(() => null) : null,
            count >= 4 ? character(offset - count).catch(() => null) : null,
            property('CaretOffset'),
        ]).catch(() => null);
        if (!result)
            return null;
        const [glyph, [field], attributes, range, first, position] = result;
        const stable = position === offset;
        if (!stable || glyph[3] <= 0 || field[3] <= 0)
            return null;
        const style = editorStyle(attributes?.[0]) ??
            (this._verified?.object === sender + path ? this._verified.style : null);
        let native = null;
        if (range && attributes?.[2] === offset + length) {
            const [begin, end] = range;
            if (begin[1] === glyph[1] && end[1] === glyph[1]) {
                native = {range, length};
            } else if (length <= 16 && revision === this._revision) {
                const middle = Array.from({length: Math.max(0, length - 2)}, (_, i) =>
                    character(offset + i + 1));
                const bounds = await Promise.all(middle).catch(() => null);
                if (bounds && revision === this._revision && await property('CaretOffset').catch(() => 0) === offset)
                    native = {range: length === 1 ? [begin] : [begin, ...bounds, end], length};
            }
        }
        const span = first && attributes?.[1] <= offset - count && first[0] < glyph[0] &&
            first[1] === glyph[1] && first[3] === glyph[3] && first[2] > 0
            ? {count, width: glyph[0] + glyph[2] - first[0]} : null;
        return {offset, glyph, field, style, native, span, stable};
    }

    resolve(estimate, cursor, win, expectedOffset = null) {
        if (!this._sample || !win || win.get_pid() !== this._pid)
            return estimate;
        const {object, offset, style, native, glyph, span} = this._sample;
        if (expectedOffset !== null && offset !== expectedOffset)
            return estimate;
        const verified = object === this._verified?.object ? this._verified : null;
        const monitor = win.get_monitor();
        const scale = monitor >= 0 ? global.display.get_monitor_scale(monitor) : 1;
        const caret = resolveBrowserCaret(estimate, this._sample, cursor,
            win.get_buffer_rect(), win.get_frame_rect(), scale, verified, this._offsets);
        if (caret === estimate)
            return estimate;
        this._verified = {...caret, object, offset, style, span};
        if (native && native.length === this._nativeLength() && style?.background)
            this._verified.native = nativeLines(caret, glyph, native.range, native.length);
        return this._verified;
    }

    stop() {
        this.invalidate();
        this._pid = 0;
        this._sender = null;
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._bus) {
            if (this._subscription)
                this._bus.signal_unsubscribe(this._subscription);
            this._bus.close(null, null);
            this._subscription = 0;
            this._bus = null;
        }
    }
}
