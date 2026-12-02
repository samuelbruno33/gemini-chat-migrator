# Gemini Open Migrator

A 100% local, open-source Firefox extension (Manifest V3) to export multi-turn conversations from one Google Gemini account and recreate them in another account, without relying on flat Google Takeout exports.

## Features
- **Read-only full export:** Automatically scrolls your sidebar and loads complete multi-turn threads from top to bottom into a clean JSON backup.
- **Multi-part import:** Splits long conversations into chunks so full context is preserved without truncation.
- **Automatic server-side rename:** Restores original chat titles via Gemini's internal RPC endpoint.
- **100% local & private:** No external servers, API keys, or tracking—everything runs directly inside your browser.

## Installation

### Option 1: Firefox Add-ons Store (Recommended)
1. Open the [Firefox Add-ons Marketplace](https://addons.mozilla.org/).
2. Search for **Gemini Open Migrator** and click **Add to Firefox**.

*(Note: Store listing is currently being published—if it is not visible yet, use Option 2 below.)*

### Option 2: Manual Installation (Temporary Add-on)
1. Download or clone this repository.
2. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**
4. Select the `manifest.json` file from the project folder.

## How to Use
1. **Export:** Log into your source Gemini account at `gemini.google.com`, open the extension popup, and click **Extract All Chats from This Account**. Once finished, click **Download Backup JSON**.
2. **Import:** Switch to your target Gemini account, open the extension, click **Load Backup JSON File...**, select your `.json` backup, and click **Import Chats to Target Account**.

## Notes on Long Conversations
- **Processing time is normal:** Long chats contain tens of thousands of characters. During export, the extension has to scroll up repeatedly to force Gemini to load older messages; during import, sending and processing very large context prompts takes several seconds per part.
- **Do not close the tab if it looks frozen:** While injecting massive blocks of text or waiting for Gemini to process a large prompt, the web page may appear momentarily unresponsive or stuck. It is still working in the background—you can check live progress anytime by opening the extension popup.
