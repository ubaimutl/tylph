<img src="docs/tylph.svg" width="72" alt="Tylph icon">

# Tylph

**Inline predictive text and autocorrect for GNOME.** Tylph suggests words and phrases as you type. It works offline in 27 languages and follows your keyboard layout.

Type `tomor` and pause. Press **Tab** to accept `tomorrow`, **Esc** to dismiss, or just keep typing.

![Firefox shows the suggested ending “row” after “tomor”](docs/screenshots/word-completion.png)

Press **Space** and Tylph suggests what comes next.

![Firefox suggests “morning” after “tomorrow”](docs/screenshots/next-word.png)

## Install from source

You’ll need GNOME on Wayland, GJS, GNOME Extensions CLI, GLib schema tools, GTK, libadwaita, libsoup and unzip. Run these commands from the project folder.

```sh
./pack.sh
./install.sh
```

Log out and sign back in. The installer backs up your previous installation.

## Typing

- **Tab** accepts a suggestion. **Esc** dismisses it.
- **Space** accepts a confident suggestion and adds a space. To keep Space for typing, choose **Preferences → Typing → Accept prediction key → Tab only**.
- **Backspace** can undo a suggestion or autocorrection within four seconds.

**Native preedit** lets the app position and wrap suggestions. It’s the default and works best in Firefox. **Shell overlay** draws suggestions beside the cursor. **Automatic** switches between the two.

## Languages

With one keyboard, Tylph starts in your desktop language. With multiple keyboards, **Follow keyboard** switches suggestions as you change layouts. For example, switch to Arabic and type `صباح ` to see **الخير**.

To use another language on the same keyboard, go to **Preferences → Languages → Add a language**. Choose it under **Use for typing**. Return to **Follow keyboard** from the top bar menu.

<details>
<summary>Included languages</summary>

Arabic, Catalan, Czech, Danish, Dutch, English, Finnish, French, German, Greek, Hebrew, Hindi, Hungarian, Indonesian, Italian, Norwegian Bokmål, Persian, Polish, Portuguese, Romanian, Russian, Slovak, Spanish, Swedish, Turkish, Ukrainian and Vietnamese.

</details>

Tylph can also use installed Hunspell dictionaries. **Download** adds words from [FrequencyWords](https://github.com/hermitdave/FrequencyWords) for most included languages. This is the only feature that connects to the internet.

## XWayland apps

Turn on **Preferences → Privacy → Suggestions in XWayland apps**. Reopen the app if needed. Type at the end of a field and press **Tab** to accept, or **Right Arrow** if selected in Typing. Space always inserts a space. Autocorrect and Backspace undo require native Wayland input.

XWayland support requires an XKB layout, an accessible text field and a cursor location from IBus. If the app omits exact letter positions, Tylph shows a small suggestion near the cursor.

## Privacy

- Tylph processes text on your device. It skips fields marked sensitive. Use **Pause in…** in the top bar menu to exclude an app.
- **Adapt from typing** saves word and phrase counts in `~/.local/share/tylph/learned.json` by default. Turn it off or clear history in **Preferences → Privacy**.
- **Precise browser positioning** uses accessibility information for layout and styling. **XWayland support** reads up to 96 characters before the cursor through AT-SPI and never learns from those fields. Both options are off by default. GNOME may leave toolkit accessibility enabled afterward.

## Troubleshooting

- **No suggestions?** Check the language, app exclusions and [XWayland setting](#xwayland-apps).
- **Missing menu?** Run `gnome-extensions prefs tylph@ubai.dev` and enable **Typing → Show top bar indicator**.

[GPL-3.0-or-later](LICENSE) · [Data and credits](tylph/data/LICENSES.txt)
