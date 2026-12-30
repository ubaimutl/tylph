<img src="tylph/data/tylph.svg" width="72" alt="Tylph icon">

# Tylph

Tylph brings **inline predictive text and autocorrect** to GNOME on Wayland. It starts in your GNOME desktop language. The 27 included languages work offline, with no account, download, or extra service.

With English selected, type `tomor` and pause. Press **Tab** to finish the word, or keep typing. Tylph waits for a short pause before showing a new suggestion.

![Firefox showing the typed prefix “tomor” and suggested ending “row”](docs/screenshots/word-completion.png)

Press **Space** after the completed word to see a next-word suggestion.

![Firefox suggesting “morning” after “tomorrow”](docs/screenshots/next-word.png)

## Install from source

Use a **GNOME Wayland** session. Tylph targets GNOME Shell 46–51. You’ll need GJS, the GNOME Extensions command-line tool, GLib schema tools, GTK 4, libadwaita, libsoup 3, and unzip.

From the project directory, run these commands as your normal user.

```sh
./pack.sh
./install.sh
```

**Log out and sign back in** to load Tylph. The installer backs up any previous installation and prints its location.

## Keyboard shortcuts

| Key | What it does |
| --- | --- |
| **Tab** | Accept the suggestion without adding a space. |
| **Space** | Accept an eligible suggestion after it’s been visible for at least 85 ms and add a space. For a known word or an uncertain completion, type a normal space. |
| **Esc** | Dismiss the suggestion and keep what you typed. |
| **Backspace** | Undo an acceptance or correction within four seconds if the app confirms the text. |

Prefer to keep Space for spaces? Open **Tylph → Preferences → Typing** and set **Accept prediction key** to **Tab only** or **Right Arrow**. You can also change the two-letter minimum for word completions.

## Type in another language

Open **Preferences → Languages**. The first row shows your system language.

1. Choose a language under **Add a language** and click **Add**.
2. Select it in the top bar’s **Language** menu or under **Use for typing**.
3. To switch automatically, choose **Follow keyboard**. Tylph uses your desktop language when a layout has no enabled match.

Try typing `merci ` in French for **beaucoup**, or `صباح ` in Arabic for **الخير**.

**Included languages** are Arabic, Catalan, Czech, Danish, Dutch, English, Finnish, French, German, Greek, Hebrew, Hindi, Hungarian, Indonesian, Italian, Norwegian Bokmål, Persian, Polish, Portuguese, Romanian, Russian, Slovak, Spanish, Swedish, Turkish, Ukrainian, and Vietnamese. Vocabulary size, next-word coverage, and typo correction vary by language.

**More words** are available through **Download** for every included language except Hindi. This is the only network feature. Preferences fetches a word list from [FrequencyWords on GitHub](https://github.com/hermitdave/FrequencyWords), verifies its checksum, and saves it under `~/.local/share/tylph/packs/`. **Delete download** keeps the built-in words and predictions.

**Other languages** can use words from an installed UTF-8 Hunspell dictionary. Tylph prefers the regional dictionary matching your locale. If your language has no built-in data or dictionary, suggestions depend on local learning. Install the matching dictionary and re-enable Tylph to pick it up.

## How suggestions appear

Choose **Preferences → Typing → Inline rendering mode**.

| Mode | When to use it |
| --- | --- |
| **Native preedit** (default) | Let the app position and wrap suggestions. The app sees temporary text before acceptance and may underline it or use its own color. Tylph falls back to the overlay when native preedit is unavailable. |
| **Shell overlay** | GNOME draws the suggestion beside the cursor and shortens it as you type matching letters. The app receives the text only when you accept. If the word won’t fit, Tylph hides it. |
| **Automatic** | Prefer the overlay. At the end of a field, use native text for Firefox line wraps or missing cursor positions in Firefox and GTK4. |

**In Firefox**, start with **Native preedit** for placement and line wrapping. Turn on **Precise browser positioning** to let Tylph dim the suggestion using **Suggestion opacity**. Firefox still controls the underline. If Tylph can’t verify where the suggested letters are, Firefox keeps its own styling.

For **Shell overlay**, precise positioning uses the editor’s font and the location of the last typed character. Tylph skips the suggestion if Firefox can’t confirm its position. No browser extension is needed.

Precise positioning is off by default. It uses GNOME’s accessibility service to check cursor location, field bounds, and text styling in supported browsers. It does not request the text through that service. **GNOME may leave system-wide toolkit accessibility enabled** after you turn the option off.

## Pause Tylph and manage privacy

- Use **Enable Tylph** in the top bar menu to pause or resume everywhere. Choose **Pause in…** to exclude the current app.
- Tylph processes nearby text locally and skips fields marked sensitive, including passwords and PINs. Some apps omit those hints. Add confidential apps under **Preferences → Privacy → Excluded Applications**.
- **Adapt from typing** is on by default. It saves words, short phrases, and counts separately for each language in a plain-text file, normally `~/.local/share/tylph/learned.json`. Turn it off to stop learning. **Clear learned words** deletes the saved history for all languages.

## Troubleshooting

- **No suggestions?** Check the language and app exclusions. Use a Wayland text field.
- **Missing menu?** Run `gnome-extensions prefs tylph@ubai.dev` and enable **Typing → Show top bar indicator**.

[GPL-3.0-or-later](LICENSE) · [Data and credits](tylph/data/LICENSES.txt)
