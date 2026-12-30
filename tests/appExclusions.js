import {matchingExclusion, toggleExclusion} from '../tylph/engine/appExclusions.js';

export function testAppExclusions(equal) {
    const codex = {appId: 'com.example.Codex', wmClass: 'Chatgpt'};
    const editor = {appId: 'com.example.Code', wmClass: 'Editor'};
    const defaults = ['code', 'org.gnome.Console'];
    equal(matchingExclusion(codex, defaults), null, 'code does not match Codex');
    equal(matchingExclusion(codex, [' ', 'example', 'chat']), null, 'ignore partial app or class matches');
    equal(matchingExclusion(editor, defaults), {rule: 'code', shared: true}, 'complete final component');
    equal(matchingExclusion(codex, [' CHATGPT ']), {rule: 'CHATGPT', shared: true}, 'case-insensitive WM class');
    equal(matchingExclusion({wmClass: 'org.gnome.Console'}, ['console']).rule, 'console', 'class suffix');
    equal(toggleExclusion({}, defaults), null, 'no target for app pause');
    equal(toggleExclusion(editor, defaults), null, 'cannot accidentally change shared exclusion');
    equal(toggleExclusion(codex, ['chatgpt']), null, 'resume never adds a second rule for a class');
    equal(toggleExclusion(editor, [editor.appId, ...defaults]), null, 'exact rule cannot override another match');
    const paused = toggleExclusion(codex, defaults);
    equal(paused, [...defaults, codex.appId], 'pause the app shown in the menu');
    equal(toggleExclusion(codex, [...paused, ' COM.EXAMPLE.CODEX ']), defaults, 'resume removes only exact duplicates');
}
