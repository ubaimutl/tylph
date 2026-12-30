import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {nativeRange, ParagraphOffsets, resolveBrowserCaret} from '../engine/placement.js';
import {editorStyle} from '../engine/typography.js';

const REGISTRY = 'org.a11y.atspi.Registry';
const REGISTRY_PATH = '/org/a11y/atspi/registry';
const EVENT = 'Object:TextCaretMoved';
const WINDOW_COORDS = 1;
const LAYOUT_DELAYS = [90, 180];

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
    constructor(onUpdate, nativeLength, log) {
        this._onUpdate = onUpdate;
        this._nativeLength = nativeLength;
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
                this._log('Browser geometry unavailable, using Wayland');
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
                if (offset > 0)
                    this._measure(bus, sender, path, offset, cancel).catch(() => {
                    });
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

    async _measure(bus, sender, path, offset, cancel, pass = 0) {
        const revision = this._revision;
        if (sender !== this._sender) {
            const [pid] = await call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'GetConnectionUnixProcessID',
                new GLib.Variant('(s)', [sender]), cancel);
            if (pid !== this._pid || revision !== this._revision)
                return;
            this._sender = sender;
        }

        const request = ++this._revision;
        const character = index => call(bus, sender, path, 'org.a11y.atspi.Text',
            'GetCharacterExtents', new GLib.Variant('(iu)', [index, WINDOW_COORDS]), cancel);
        const length = pass > 0 ? this._nativeLength() : 0;
        const [glyph, [field], attributes, range, position] = await Promise.all([
            character(offset - 1),
            call(bus, sender, path, 'org.a11y.atspi.Component', 'GetExtents',
                new GLib.Variant('(u)', [WINDOW_COORDS]), cancel),
            call(bus, sender, path, 'org.a11y.atspi.Text', 'GetAttributeRun',
                new GLib.Variant('(ib)', [offset - 1, true]), cancel, 50).catch(() => null),
            length ? Promise.all([character(offset), character(offset + length - 1)])
                .catch(() => null) : null,
            pass > 0 ? call(bus, sender, path, 'org.freedesktop.DBus.Properties', 'Get',
                new GLib.Variant('(ss)', ['org.a11y.atspi.Text', 'CaretOffset']), cancel)
                .catch(() => null) : null,
        ]);
        if (request !== this._revision || cancel.is_cancelled())
            return;
        const stable = position?.[0]?.unpack() === offset;
        if (position && !stable) {
            this._sample = null;
            this._onUpdate();
            return;
        }
        const style = editorStyle(attributes?.[0]);
        const native = stable && range && attributes?.[2] === offset + length ? {range, length} : null;
        this._sample = {offset, glyph, field, object: sender + path, style, native, stable};
        this._cancelRefresh();
        if (pass < LAYOUT_DELAYS.length) {
            this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LAYOUT_DELAYS[pass], () => {
                this._refreshId = 0;
                if (request === this._revision && (pass === 0 || this._verified?.object === sender + path))
                    this._measure(bus, sender, path, offset, cancel, pass + 1).catch(() => {});
                return GLib.SOURCE_REMOVE;
            });
        }
        this._onUpdate();
    }

    resolve(estimate, cursor, win, expectedOffset = null) {
        if (!this._sample || !win || win.get_pid() !== this._pid)
            return estimate;
        const {object, offset, style, native, glyph} = this._sample;
        if (expectedOffset !== null && offset !== expectedOffset)
            return estimate;
        const verified = object === this._verified?.object ? this._verified : null;
        const monitor = win.get_monitor();
        const scale = monitor >= 0 ? global.display.get_monitor_scale(monitor) : 1;
        const caret = resolveBrowserCaret(estimate, this._sample, cursor,
            win.get_buffer_rect(), win.get_frame_rect(), scale, verified, this._offsets);
        if (caret === estimate)
            return estimate;
        this._verified = {...caret, object, offset, style};
        if (native && native.length === this._nativeLength() && style?.background)
            this._verified.native = nativeRange(caret, glyph, ...native.range, native.length);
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
