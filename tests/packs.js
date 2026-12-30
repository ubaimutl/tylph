import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {dictionaries, packFile} from '../tylph/engine/languages.js';
import {Predictor} from '../tylph/engine/predictor.js';
import {verifiedWords} from '../tylph/prefs/languages.js';

function check(value, message) {
    if (!value)
        throw new Error(message);
}

async function until(condition) {
    for (let i = 0; i < 200; i++) {
        if (condition())
            return;
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_LOW, 5, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    throw new Error('Timed out waiting for the dictionary');
}

const dir = GLib.dir_make_tmp('tylph-models-XXXXXX');
GLib.setenv('XDG_DATA_HOME', dir, true);
GLib.setenv('XDG_DATA_DIRS', dir, true);
check(GLib.get_user_data_dir() === dir, 'test requires a private data directory');
const pack = packFile('fr');
const files = [
    [pack.get_path(), 'zzspecial\nzzalpha\n'],
    [dir + '/hunspell/fr_FR.dic', '2\nzzalphabet/ABC\nzzdictionary/AB\n'],
    [dir + '/hunspell/fr_CA.dic', '1\nzzregional/AB\n'],
    [dir + '/hunspell/eo.dic', '1\nsaluton/AB\n'],
];
GLib.mkdir_with_parents(dir + '/hunspell', 0o700);
GLib.mkdir_with_parents(dir + '/tylph/packs', 0o700);
for (const [path, content] of files)
    GLib.file_set_contents(path, content);

const data = GLib.get_current_dir() + '/tylph/data';
const p = new Predictor(data);
try {
    check(p.language === 'fr', 'expected a French desktop locale');
    check(p.predictNextWord('merci').word === 'beaucoup', 'starter must be ready synchronously');
    check(dictionaries(['fr_CA.UTF-8']).get('fr').get_basename() === 'fr_CA.dic', 'regional preference');
    await until(() => p.isKnownWord('zzdictionary'));
    check(p.predictCompletion('zz').word === 'zzspecial', 'preserve frequency order above Hunspell');
    check(p.isKnownWord('zzalpha'), 'download and Hunspell coexist');
    check(!p.isKnownWord('zzregional'), 'one regional dictionary');
    pack.delete(null);
    p.setLanguage('fr', true);
    await until(() => p.isKnownWord('zzdictionary'));
    check(!p.isKnownWord('zzspecial'), 'removed download must disappear');
    check(p.predictNextWord('merci').word === 'beaucoup', 'retain built-in context after delete');

    p.setLanguage('eo');
    await until(() => p.isKnownWord('saluton'));
    check(p.predictCompletion('sal').word === 'saluton', 'unbundled language from Hunspell');
    check(!p.isKnownWord('zzdictionary'), 'previous language must be unloaded');
    check(packFile('../fr') === null && packFile('hi') === null, 'limit downloads to approved IDs');
    let rejected = false;
    try {
        verifiedWords('fr', new GLib.Bytes(new TextEncoder().encode('unexpected data')));
    } catch (error) {
        rejected = error.message.includes('checksum');
    }
    check(rejected, 'reject a changed download before writing');
    GLib.file_set_contents(pack.get_path(), 'zzinterrupted\n'.repeat(20000));
    p.setLanguage('fr');
    await until(() => p._indexId !== 0);
    p.setLanguage('hi');
    check(!p._indexId && !p._reading, 'switch cancels a pending index');
    p.setLanguage('fr');
    check(p._reading instanceof Gio.Cancellable, 'expected a pending read');
} finally {
    p.destroy();
    for (const [path] of files)
        GLib.unlink(path);
    for (const sub of ['/tylph/packs', '/tylph', '/hunspell', ''])
        GLib.rmdir(dir + sub);
}
check(!p._indexId && !p._reading && !p._saveTimerId, 'destroy releases pending work');
print('Language pack checks passed');
