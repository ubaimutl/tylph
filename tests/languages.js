import GLib from 'gi://GLib';
import {Predictor} from '../tylph/engine/predictor.js';
import {BUNDLED, enabledLanguages, mainLanguage, parseWords, resolveLanguage} from '../tylph/engine/languages.js';

export function testLanguages(equal, data) {
    equal(mainLanguage(['fr_CA.UTF-8', 'en']), 'fr', 'system language before keyboard');
    equal(mainLanguage(['C.UTF-8', 'C']), 'en', 'POSIX fallback');
    equal(resolveLanguage('system', 'us', ['de', 'en']), 'de', 'system mode');
    equal(resolveLanguage('auto', 'us+intl', ['de', 'en']), 'en', 'layout variant');
    equal(resolveLanguage('auto', 'fr', ['de', 'en']), 'de', 'unselected layout');
    equal(resolveLanguage('auto', 'ara', ['de', 'ar']), 'ar', 'Arabic keyboard');
    equal(resolveLanguage('de_DE', 'us', ['en', 'de']), 'de', 'legacy choice');
    equal(parseWords('3\nbonjour/AB\nmerci 100\n42\nbonjour\n***'), ['bonjour', 'merci'], 'dictionary parsing');

    equal(resolveLanguage('auto', 'es+cat', ['en', 'es', 'ca']), 'ca', 'Catalan variant');
    equal(resolveLanguage('auto', 'ch+fr', ['de', 'fr']), 'fr', 'Swiss French keyboard');
    equal(resolveLanguage('auto', 'no', ['en', 'nb']), 'nb', 'Norwegian keyboard');
    equal(mainLanguage(['no_NO']), 'nb', 'Bokmål locale alias');
    const settings = {get_strv: () => ['fr', 'es', 'fr'], get_string: () => 'system'};
    equal(enabledLanguages(settings, 'fr'), ['fr', 'es'], 'system language always first');

    const dir = GLib.dir_make_tmp('tylph-language-test-XXXXXX');
    const learnedPath = dir + '/learned.json';
    const p = new Predictor(data, {learnedPath});
    equal(p.language, mainLanguage(), 'initial system language');
    for (const code of BUNDLED) {
        const [, bytes] = GLib.file_get_contents(`${data}/${code}.json`);
        const model = JSON.parse(new TextDecoder().decode(bytes));
        equal(model.words.length >= 3500, true, code + ' offline vocabulary');
        p.setLanguage(code);
        const word = model.words.find(w => w.length >= 5);
        equal(Boolean(p.predictCompletion(word.slice(0, 3))), true, code + ' offline completion');
        const context = Object.keys(model.tri)[0];
        equal(Boolean(p.predictNextWord(context.split(' '))), true, code + ' offline trigram');
    }
    for (const [lang, word, next] of [
        ['ca', 'bon', 'dia'], ['cs', 'dobrý', 'den'], ['da', 'god', 'morgen'],
        ['el', 'καλή', 'μέρα'], ['fa', 'صبح', 'بخیر'], ['fi', 'hyvää', 'huomenta'],
        ['he', 'בוקר', 'טוב'], ['hi', 'सुप्रभात', 'दोस्तों'], ['hu', 'jó', 'reggelt'],
        ['nb', 'god', 'morgen'], ['ro', 'bună', 'dimineața'], ['sk', 'dobrý', 'deň'],
        ['vi', 'xin', 'chào'],
        ['fr', 'merci', 'beaucoup'], ['es', 'buenos', 'días'], ['ar', 'صباح', 'الخير'],
        ['ru', 'добрый', 'день'], ['uk', 'як', 'справи'], ['tr', 'iyi', 'günler'],
        ['it', 'grazie', 'mille'], ['pt', 'bom', 'dia'], ['pl', 'dzień', 'dobry'],
        ['sv', 'god', 'morgon'], ['id', 'terima', 'kasih'], ['nl', 'tot', 'ziens'],
    ]) {
        p.setLanguage(lang);
        equal(p.predictNextWord([word])?.word, next, lang + ' next word');
        equal(p.predictCompletion(next.slice(0, 2), [word])?.word, next, lang + ' completion');
    }
    p.setLanguage('tr');
    equal(p.predictNextWord(['İyi']).word, 'günler', 'Turkish dotted I');
    p.setLanguage('fr');
    for (let i = 0; i < 2; i++)
        p.recordCommittedWord('soleil', ['zztest']);
    p.setLanguage('es');
    equal(p.predictNextWord(['zztest']), null, 'learning is per language');
    p.destroy();
    const restored = new Predictor(data, {learnedPath});
    restored.setLanguage('fr');
    equal(restored.predictNextWord(['zztest'])?.word, 'soleil', 'restore personal data');
    restored.clearLearned();
    restored.setLanguage('es');
    restored.setLanguage('fr');
    equal(restored.predictNextWord(['zztest']), null, 'clear all languages');
    restored.destroy();
    GLib.rmdir(dir);
}
