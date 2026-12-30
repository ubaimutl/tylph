export function matchingExclusion({appId, wmClass}, rules) {
    const id = appId?.toLowerCase();
    const wm = wmClass?.toLowerCase();
    let exact = null;
    for (const entry of rules) {
        const rule = entry.trim();
        const key = rule.toLowerCase();
        if (!key)
            continue;
        if (key === id)
            exact = {rule, shared: false};
        else if (key === wm || id?.endsWith(`.${key}`) || wm?.endsWith(`.${key}`))
            return {rule, shared: true};
    }
    return exact;
}

export function toggleExclusion(app, rules) {
    const match = matchingExclusion(app, rules);
    if (!app.appId || match?.shared)
        return null;
    if (!match)
        return [...rules, app.appId];
    const id = app.appId.toLowerCase();
    return rules.filter(entry => entry.trim().toLowerCase() !== id);
}
