# Gemini Open Migrator

A 100% local, open-source Firefox extension (Manifest V3) to export multi-turn conversations from one Google Gemini account and recreate them in another account—without relying on flat Google Takeout exports.

## Features

- **Read-only full export:** Scrolls your sidebar and loads complete multi-turn threads from top to bottom into a clean JSON backup.
- **Multi-part import:** Automatically splits long conversations into chunks so full context is preserved.
- **Automatic server-side rename:** Restores original chat titles via Gemini's internal RPC endpoint.
- **100% local:** No external servers or tracking; everything runs inside your browser.

## Installation (Temporary Add-on in Firefox)

1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**
3. Select the `manifest.json` file from this repository.
