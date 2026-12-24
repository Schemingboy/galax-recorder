# Changelog

Recent versions only. The [Chinese changelog](https://github.com/Schemingboy/galax-recorder/blob/main/CHANGELOG.md) is complete, including the early versions that were never released publicly.

## v2.7.0 · 2026-12-23

You can now see each session as moonlight on the sea, and the interface is available in English.

### New

- A moonlit sea in the panel while recording: the louder the audio, the wider the light. If your graphics card can't draw it, level meters are shown instead.
- After you stop, the panel shows "Saved" with a button to open the folder.
- Play recordings directly from the library; search appears once you have four.
- English interface, chosen by your browser language.

### Changed

- One row per recording in the library. Entries whose files you deleted or moved are collapsed and can be removed after a confirmation.
- New installs save to `Downloads/拾音/`; existing installs keep `dukang/`.

### Fixed

- An occasional connection message right after the browser started no longer appears.

### Where to get it

- December 2026: published on Edge Add-ons. The store build drops the `scripting` permission, which only served to clean up after v1.
- Chrome users can install the same store package from Crx搜搜 (crxsoso.com), a third-party site. Shiyin is not on the Chrome Web Store.

### Before you update

- If you installed from the ZIP, save all recordings as files before switching to the store version. The two don't share a library, and removing the old one deletes its local backups.

## v2.6.3 · 2026-12-21

Switches no longer flicker, and the time wheels move more smoothly.

### Fixed

- Toggling Microphone or Monitor made other controls flash grey and switches jump back to their old value.

## v2.6.2 · 2026-12-20

The toolbar popup is readable again.

### Fixed

- Opening Shiyin from the toolbar could produce a very narrow popup with vertical text and switches pushed off the edge.

## v2.5.1 · 2026-12-12

Long recordings survive small disk or encoder errors, and you get a notification if one really stops.

### New

- A system notification when a recording stops unexpectedly; click it to resume. Adds the Notifications permission.
- Backups are removed automatically 7 days after saving, only if the saved file is still where it was.

### Fixed

- A temporary disk write failure stopped the recording.
- A single encoder error stopped the recording.
- A full temporary file area meant the recording could not be saved.
- When the encoder could not restart, recording stopped without telling you.
