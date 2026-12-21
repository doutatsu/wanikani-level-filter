# WaniKani Level Filter

A userscript that allows you to filter WaniKani reviews by level during active review sessions. Select a specific level from a dropdown menu, and only review items from that level; items from other levels are held back until you pick their level or "All Levels".

## Features

- **Real-time filtering** during active review sessions
- **Simple dropdown UI** at the top-left of the review page
- **SRS sorting** - items are sorted by SRS stage (as WaniKani reports it for the session), highest first by default, with a toggle button that cycles through descending (`SRS ↓`), ascending (`SRS ↑`), and no sorting (`SRS —`, the original random order)
- **Level persistence** - your selection and sort direction are saved across sessions
- **Accurate quiz statistics** - the review header's "to go" count and progress bar reflect the selected level; "completed" stays the session-wide total
- **Automatic level switching** - when the selected level runs out, the filter moves to the closest level that still has reviews (preferring the lower one on a tie)
- **Back-to-back mode** - an optional `B2B` toggle makes you finish each item's meaning and reading before moving on to the next item, instead of WaniKani mixing questions from different items
- **No repeats** - changing the level or sort mode mid-session never brings back items you have already answered
- **Empty queue detection** - shows a message if no items from the selected level are available
- **Safe failure** - if WaniKani's item data cannot be loaded, the filter tells you and stays out of the way for that session

## Prerequisites

This script requires the **WaniKani Open Framework (WKOF)** to function.

1. Install a userscript manager:
   - **Chrome/Edge**: [Tampermonkey](https://www.tampermonkey.net/) (recommended) or [Violentmonkey](https://violentmonkey.github.io/)
   - **Firefox**: [Tampermonkey](https://www.tampermonkey.net/) or [Greasemonkey](https://www.greasespot.net/)
   - **Safari**: [Userscripts](https://apps.apple.com/app/userscripts/id1463298887)

2. Install the **WaniKani Open Framework**:
   - [Install from GreasyFork](https://greasyfork.org/en/scripts/38582-wanikani-open-framework)
   - Or follow the [installation instructions](https://community.wanikani.com/t/instructions-installing-wanikani-open-framework/28549)

## Installation

1. Make sure you have WKOF installed (see Prerequisites)
2. Click here to install: [wanikani-level-filter.user.js](wanikani-level-filter.user.js)
3. Your userscript manager will prompt you to confirm installation
4. Click "Install" or "Confirm"

Alternative: Copy the contents of `wanikani-level-filter.user.js` and create a new userscript in your userscript manager.

## Usage

1. Navigate to a WaniKani review session: https://www.wanikani.com/subjects/review (extra study sessions work too)
2. Look for the **"Level:"** dropdown at the top-left of the page
3. Select a level from the dropdown (or choose "All Levels" to disable filtering)
4. Start your reviews - only items from the selected level will come up
5. Use the **SRS toggle** next to the dropdown to cycle the sort mode: highest-first (`SRS ↓`, the default) → lowest-first (`SRS ↑`) → no sorting (`SRS —`, original random order)
6. Use the **B2B toggle** to switch between the two question orders:
   - **Off** (the default): WaniKani's usual order, where you might answer an item's reading, get the meaning of a different item, and only come back to the first one later
   - **On** (highlighted in blue): you answer each item's meaning and reading before the next item comes up, and items come up strictly in the queue's order, so the SRS sort is followed exactly
7. Your level, sort and back-to-back choices are saved and will persist across review sessions

### How It Works

- The script uses the WaniKani Queue Manipulator (loaded automatically) to rebuild the review queue whenever you change the level or sort mode
- When a specific level is selected, only that level's items are kept in the active queue
- Items from other levels are not removed from WaniKani - they come back as soon as you pick their level or "All Levels"
- When the selected level has nothing left, the script switches to the closest level that still has reviews and shows a short notification
- Items you have already answered are left out whenever the queue is rebuilt (WaniKani no longer announces finished items, so the script works this out from its live quiz queue, checked against the "completed" counter)
- Only review and extra study sessions are filtered; lessons are never touched
- Back-to-back mode uses WaniKani's own setting for this (the one it uses in extra study). While the toggle is off, the script leaves that setting alone, so another script that manages it keeps working. Switching the toggle mid-session makes WaniKani forget an item you have half answered, so that item is asked in full again

## Development

The tests load the script into stand-in WaniKani pages in headless Chromium, with fake versions of WKOF, WaniKani's quiz controllers and Turbo navigation. Most use a fake Queue Manipulator; the Turbo navigation tests run the real one (the pinned version, copied unchanged into `tests/vendor`). They need Node.js 20 or newer.

```bash
npm install
```

```bash
npx playwright install chromium
```

```bash
npm test
```

## License

MIT License - see [LICENSE](LICENSE) file for details

## Credits

- Built on top of the [WaniKani Open Framework](https://github.com/rfindley/wanikani-open-framework) by rfindley
- Inspired by various WaniKani userscripts from the community
