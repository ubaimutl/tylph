import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const DOWNLOADS = {
    ar: 'bbe98b4b92902b392bdefa2e555a108fdb42a5dd79d261674be5ab666229e19f',
    ca: '3140bdce43ae1cd40b2dfa2ec1291f4917f477ff7d0573e4b77c6f1bc1d3ffad',
    cs: '1fb0576ef07cf5a543789d394cde1168573fc9e7adf427fd143249fd5547458d',
    da: '6a83e4deb5e38d873b1ccfb4be4fb25903878c07c8522af708027ac8b540c6b1',
    de: 'd9e50546fd7e8b6fe6542a2b33c51d1331092b2a3916ec09f80d97856068705b',
    el: '7ec8f6de52c38f36a04add5d1613b116aed576e10c5e3b40d0001e8572de978c',
    en: '5351ff405b1126ef555791dd4d9798a48e3e9a501a9fc481a9da957752cfb458',
    es: 'dcff3ad4316192f4dc4ff7d26e637c6ff314ef1ca0f3f720c5649018a71056c0',
    fa: '96ea178f77022cdb2d358feb75a4fc474754daa224a4beba296ad777a514bdf7',
    fi: '8bc1d43dd54ea0c4432b1f6ae497759a332e984224819cf8a4f2337681c803b4',
    fr: 'f81f7c570b6433764da99aa30f4dfb08d81c5926301377b709af23a13b1f9596',
    he: '0069e931eb1ca0aaf638ea806b0d9d5810d787c51ada944da564a2fb213af41d',
    hu: 'b765780a1277c3b1e326205c972b1ea1631732ec54ab489d13d21618ceab4fec',
    id: 'f2eea0da9735b7040efbfa813f5f875ec931de5a0ec70a6f28213ea60a87bb38',
    it: 'bb96cdcb56d28342c1e909db6b2525448b7767136b7e86a2ccc649a1be66fc19',
    nb: 'd5808d8ec04603b765c09c06a03f0273ccf36bb35a3902287e56b7e7d872ca92',
    nl: '099bd0c27b514d54284360ad9ce2b4ef7b6903b22e848b67ab10f6aa2adb4baa',
    pl: '50bf8d30d1ed4f5cedceb3e40e74d793ec6bec0f16d9f3dd0a2c9e313402e10f',
    pt: 'f97704382f97273ff59488b1885e7ac90d20f81fd92e5fbad3e3ce43633f495c',
    ro: 'af4d7d1fc980ee7f988a5114dd34478dd5c7abd1e66a45c25a5da330f06faba5',
    ru: '6095f507cc167488ec66ada5a85ac50433503a08ad24a07c6eabdf54352c4e7f',
    sk: '10eddbcd086ff26a814a140e1d5b20a1ba0ee8b0870be1a9a09268ba7aeaa094',
    sv: '566d0614a54f3c243bca4097c9bb824d46275abff31582157e73c166b7089500',
    tr: '480192844e7fdfe9591bbf0b9cfbb96ed5751cfbba7024fd45d8cb7508e07d5c',
    uk: '881686fe66a168b79f6a9ee2f6cbbf944cfb12bfb7040913ef535cb29bd86ec9',
    vi: '3f5b112e4324136c2ba82d3151038607e3dd1dfa0911c226929d7544cc11adf3',
};
export const BUNDLED = [...Object.keys(DOWNLOADS), 'hi'];

export function languageCode(locale) {
    const code = locale?.split(/[_.@+-]/)[0].toLowerCase();
    if (code === 'no')
        return 'nb';
    return /^[a-z]{2,3}$/.test(code) ? code : null;
}

export function mainLanguage(locales = GLib.get_language_names()) {
    return locales.map(languageCode).find(Boolean) ?? 'en';
}

export function languageName(code) {
    return new Intl.DisplayNames(undefined, {type: 'language'}).of(code);
}

export function enabledLanguages(settings, main = mainLanguage()) {
    const codes = settings.get_strv('additional-languages').map(languageCode);
    const selected = settings.get_string('language');
    if (!['auto', 'system'].includes(selected))
        codes.push(languageCode(selected));
    return [...new Set([main, ...codes.filter(Boolean)])];
}

const LAYOUT_LANGUAGES = new Map(Object.entries({
    us: 'en', gb: 'en', au: 'en', ca: 'fr', at: 'de', ch: 'de', br: 'pt', latam: 'es',
    ua: 'uk', se: 'sv', ara: 'ar', eg: 'ar', ir: 'fa', il: 'he', gr: 'el',
    cz: 'cs', dk: 'da', in: 'hi', no: 'nb', jp: 'ja', kr: 'ko', cn: 'zh',
    'ch+fr': 'fr', 'es+cat': 'ca',
}));

export function resolveLanguage(choice, source, enabled, {shortName, multiple = false} = {}) {
    const [main] = enabled;
    if (choice === 'system')
        return main;
    if (choice !== 'auto')
        return languageCode(choice) ?? main;
    const hint = languageCode(shortName?.replace(/[₀-₉]+$/, ''));
    const layout = source?.split('+')[0];
    const code = BUNDLED.includes(hint) ? hint :
        LAYOUT_LANGUAGES.get(source) ?? LAYOUT_LANGUAGES.get(layout) ?? languageCode(layout);
    return enabled.includes(code) || (multiple && BUNDLED.includes(code)) ? code : main;
}

export function dictionaries(locales = GLib.get_language_names(),
    dirs = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()]) {
    const found = new Map();
    const preferred = locales.map(locale => locale.split(/[.@]/)[0].replace('-', '_').toLowerCase());
    const ranks = new Map();
    for (const dir of dirs) {
        for (const sub of ['hunspell', 'myspell', 'myspell/dicts']) {
            const folder = Gio.File.new_for_path(`${dir}/${sub}`);
            let files;
            try {
                files = folder.enumerate_children('standard::name,standard::size,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                for (let info; (info = files.next_file(null));) {
                    const name = info.get_name();
                    const match = /^([a-z]{2,3})(?:[-_][a-zA-Z0-9_-]+)?\.dic$/.exec(name);
                    if (!match || info.get_file_type() !== Gio.FileType.REGULAR ||
                        info.get_size() > 8000000)
                        continue;
                    const lang = languageCode(match[1]);
                    const locale = name.slice(0, -4).replace('-', '_').toLowerCase();
                    const index = preferred.indexOf(locale);
                    const rank = index >= 0 ? index : preferred.length + Number(locale !== lang);
                    const old = ranks.get(lang);
                    if (!old || rank < old.rank || (rank === old.rank && locale < old.locale)) {
                        ranks.set(lang, {rank, locale});
                        found.set(lang, folder.get_child(name));
                    }
                }
            } catch {} finally {
                files?.close(null);
            }
        }
    }
    return found;
}

export function packFile(code) {
    if (!Object.hasOwn(DOWNLOADS, code))
        return null;
    return Gio.File.new_for_path(`${GLib.get_user_data_dir()}/tylph/packs/${code}.txt`);
}

export function parseWords(text, limit = 50000) {
    const words = new Set();
    for (const line of Array.isArray(text) ? text : text.split('\n')) {
        const word = line.split(/[\s/]/, 1)[0].normalize('NFC');
        if (/^\p{L}[\p{L}\p{M}'’-]{1,39}$/u.test(word))
            words.add(word);
        if (words.size >= limit)
            break;
    }
    return [...words];
}
