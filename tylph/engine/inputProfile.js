export function identifyToolkit(ids, mappings = '') {
    const names = ids.filter(Boolean).join(' ').toLowerCase();
    if (/(^|[. _-])(firefox|librewolf|waterfox|floorp|zen|thunderbird)([. _-]|$)/.test(names) ||
        mappings.includes('libxul.so'))
        return 'firefox';
    if (/(^|[. _-])(chromium|chrome|google-chrome|brave|brave-browser|msedge|microsoft-edge|vivaldi|electron|slack|discord|code|codium|obsidian|chatgpt)([. _-]|$)/.test(names) ||
        /libelectron|\/electron\b|\/chromium\b|chrome_\d+_percent\.pak|\/chrome\.pak/.test(mappings))
        return 'chromium';
    if (mappings.includes('libgtk-4.so'))
        return 'gtk4';
    if (mappings.includes('libgtk-3.so'))
        return 'gtk3';
    if (/libQt[56]/.test(mappings))
        return 'qt';
    return 'other';
}

const PROFILES = {
    firefox: {settleMs: 16, maxLag: 8, preKeyRect: true},
    gtk4: {settleMs: 22, maxLag: 2, preferLayout: true},
    chromium: {settleMs: 26, maxLag: 4, preferLayout: true},
    other: {settleMs: 18, maxLag: 5},
};

export function inputProfile(toolkit) {
    return PROFILES[toolkit] ?? PROFILES.other;
}
