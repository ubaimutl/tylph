import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const REGISTRY = 'org.a11y.atspi.Registry';
const REGISTRY_PATH = '/org/a11y/atspi/registry';

export function call(bus, name, path, iface, method, params, cancellable, timeout = 150) {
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

export async function openBus(cancel) {
    const [address] = await call(Gio.DBus.session, 'org.a11y.Bus', '/org/a11y/bus',
        'org.a11y.Bus', 'GetAddress', null, cancel, 1500);
    return connect(address, cancel);
}

export function registerEvent(bus, event, cancel) {
    return call(bus, REGISTRY, REGISTRY_PATH, REGISTRY, 'RegisterEvent',
        new GLib.Variant('(sass)', [event, [], '']), cancel, 1500);
}

export async function senderPid(bus, sender, cancel) {
    const [pid] = await call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'GetConnectionUnixProcessID',
        new GLib.Variant('(s)', [sender]), cancel);
    return pid;
}
