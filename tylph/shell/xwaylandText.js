import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {editableField, editableParagraph} from '../engine/xwayland.js';
import {editorStyle} from '../engine/typography.js';
import {call, openBus, registerEvent, REGISTRY, senderPid} from './accessibility.js';

const ROOT = '/org/a11y/atspi/accessible/root';
const ACCESSIBLE = 'org.a11y.atspi.Accessible';
const OBJECT = 'org.a11y.atspi.Event.Object';
const TEXT = 'org.a11y.atspi.Text';
const CONTEXT = 96;

export class XwaylandText {
    constructor(onEdit, log) {
        this._pid = 0;
        this._onEdit = onEdit;
        this._cancel = new Gio.Cancellable();
        this._signals = [];
        this._log = log;
        this._listen().catch(() => this._unavailable());
    }

    _unavailable() {
        if (!this._cancel.is_cancelled())
            this._log('XWayland accessibility unavailable');
    }

    async _listen() {
        const bus = await openBus(this._cancel);
        if (this._cancel.is_cancelled()) {
            bus.close(null, null);
            return;
        }
        this._bus = bus;
        this._registryId = bus.signal_subscribe(REGISTRY, OBJECT, 'ChildrenChanged',
            ROOT, 'add', Gio.DBusSignalFlags.NONE, () => {
                if (this._pid && !this._sender)
                    this._findClient(this._pid).catch(() => this._unavailable());
            });
        for (const event of ['TextCaretMoved', 'TextChanged', 'TextSelectionChanged', 'StateChanged:focused'])
            await registerEvent(bus, 'Object:' + event, this._cancel);
        if (this._pid && !this._sender)
            await this._findClient(this._pid);
    }

    focus(pid) {
        if (pid === this._pid)
            return;
        for (const id of this._signals)
            this._bus.signal_unsubscribe(id);
        this._signals = [];
        this._sender = null;
        this._pid = pid;
        if (pid && this._bus)
            this._findClient(pid).catch(() => this._unavailable());
    }

    async _findClient(pid) {
        const [apps] = await call(this._bus, REGISTRY, ROOT, ACCESSIBLE,
            'GetChildren', null, this._cancel);
        const matches = await Promise.all(apps.map(async ([name]) =>
            await senderPid(this._bus, name, this._cancel).catch(() => 0) === pid));
        const app = apps[matches.indexOf(true)];
        if (!app || this._pid !== pid || this._sender || this._cancel.is_cancelled())
            return;
        const [sender, path] = app;
        this._sender = sender;
        for (const event of ['TextChanged', 'TextCaretMoved', 'TextSelectionChanged', 'StateChanged']) {
            const focus = event === 'StateChanged';
            this._signals.push(this._bus.signal_subscribe(sender, OBJECT, event, null,
                focus ? 'focused' : null, Gio.DBusSignalFlags.NONE,
                (_bus, _name, target, _iface, signal, args) => {
                    if (this._sender !== sender)
                        return;
                    const detail = args.get_child_value(0).get_string()[0];
                    const offset = args.get_child_value(1).get_int32();
                    const length = args.get_child_value(2).get_int32();
                    this._onEdit(target, signal, detail, offset, length);
                }));
        }

        await call(this._bus, sender, path, ACCESSIBLE, 'GetAttributes', null, this._cancel, 1500);
    }

    async _editable(sender, path, current) {
        const inspect = async target => {
            const results = await Promise.all(['GetRole', 'GetState', 'GetAttributes'].map(method =>
                call(this._bus, sender, target, ACCESSIBLE, method, null, this._cancel)));
            return results.map(([value]) => value);
        };
        const field = await inspect(path);
        if (!current())
            return false;
        if (editableField(...field))
            return true;
        if (!editableParagraph(...field))
            return false;
        const [parent] = await call(this._bus, sender, path, 'org.freedesktop.DBus.Properties',
            'Get', new GLib.Variant('(ss)', [ACCESSIBLE, 'Parent']), this._cancel);
        const [owner, editor] = parent.deepUnpack();
        if (owner !== sender || !current())
            return false;
        const [container, [selections]] = await Promise.all([
            inspect(editor),
            call(this._bus, sender, editor, TEXT, 'GetNSelections', null, this._cancel),
        ]);
        return selections === 0 && editableField(...container);
    }

    async read(path, end, current, geometry = true) {
        const sender = this._sender;
        const query = (iface, method, params = null) =>
            call(this._bus, sender, path, iface, method, params, this._cancel);
        const text = (method, params) => query(TEXT, method, params);
        const property = name => query('org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [TEXT, name])).then(([value]) => value.unpack());
        if (!await this._editable(sender, path, current) || !current())
            return null;
        const [caret, count, [selections]] = await Promise.all([
            property('CaretOffset'), property('CharacterCount'), text('GetNSelections'),
        ]);
        if (!current() || caret !== end || count !== end || selections !== 0)
            return null;
        const start = Math.max(0, end - CONTEXT);
        const [before] = await text('GetText', new GLib.Variant('(ii)', [start, end]));
        if (!current() || Array.from(before).length !== end - start || !before)
            return null;
        if (!geometry)
            return {before};
        const [glyph, component, run] = await Promise.all([
            text('GetCharacterExtents', new GLib.Variant('(iu)', [end - 1, 0])).catch(() => null),
            query('org.a11y.atspi.Component', 'GetExtents',
                new GLib.Variant('(u)', [0])).catch(() => null),
            text('GetAttributeRun', new GLib.Variant('(ib)', [end - 1, true])).catch(() => null),
        ]);
        return {before, glyph, field: component?.[0], style: editorStyle(run?.[0])};
    }

    destroy() {
        this.focus(0);
        this._cancel.cancel();
        if (this._bus) {
            this._bus.signal_unsubscribe(this._registryId);
            this._bus.close(null, null);
        }
    }
}
