'use strict';

// Behaviour tests for wanikani-level-filter.user.js, run in a real browser
// against a stand-in WaniKani page (see support/wanikani-mock.js).
// Run with: npm test

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startHarness, SCRIPT, ALL_IDS, idsOfLevel, wkSrsOf } = require('./support/wanikani-mock');

const LEVEL_KEY = 'wk-level-filter-selection';
const BACK_TO_BACK_KEY = 'wk-level-filter-back-to-back';

let harness;
before(async () => {
  harness = await startHarness();
});
after(async () => {
  await harness.close();
});

// ---- helpers

/** Open a page and wait until the Queue Manipulator has run the filter. */
async function openReview(options = {}) {
  const opened = await harness.openPage(options);
  await opened.page.waitForFunction(() => window.__wk.calls.length > 0);
  await opened.page.waitForTimeout(50);
  return opened;
}

const menuCount = page => page.evaluate(() => document.querySelectorAll('#level-filter-container').length);
const activeQueue = page => page.evaluate(() => window.__wk.activeQueue);
const storedLevel = page => page.evaluate(key => localStorage.getItem(key), LEVEL_KEY);
const dropdownValue = page => page.evaluate(() => document.getElementById('level-filter-dropdown').value);
const dropdownLevels = page => page.evaluate(() =>
  [...document.querySelectorAll('#level-filter-dropdown option')].map(option => option.value));
const notificationText = page => page.evaluate(() => {
  const notes = document.querySelectorAll('.level-filter-notification');
  return notes.length ? notes[notes.length - 1].textContent : null;
});
const remainingCount = page => page.evaluate(() =>
  document.querySelector('[data-quiz-statistics-target="remainingCount"]').textContent);

async function turboVisit(page, pathname, queueIds = []) {
  const visited = await page.evaluate(([p, ids]) => window.__wk.turboVisit(p, ids), [pathname, queueIds]);
  await page.waitForTimeout(80); // initializeLevelFilter runs on a timer after turbo:load
  return visited;
}

/** Click WaniKani's home button (without the browser actually navigating). */
async function clickHome(page) {
  await page.evaluate(() => {
    const link = document.querySelector('header a');
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
  });
}

/** Leave the session the way a user does: home button, then the Turbo visit. */
async function goToDashboard(page) {
  await clickHome(page);
  assert.equal(await turboVisit(page, '/dashboard'), true, 'leaving for the dashboard was blocked');
}

async function refresh(page) {
  await page.evaluate(() => window.wkQueue.refresh());
  await page.waitForTimeout(30);
}

async function answer(page, count) {
  const done = await page.evaluate(n => window.__wk.answer(n), count);
  await page.waitForTimeout(30); // statistics sync runs on a timer
  return done;
}

const srsOrder = ids => ids.map(wkSrsOf);
const isSorted = (values, direction) =>
  values.every((value, i) => i === 0 || (direction === 'desc' ? values[i - 1] >= value : values[i - 1] <= value));

// ---- tests

describe('menu', () => {
  test('builds exactly one menu, even though the filter runs before the header check', async () => {
    const { page } = await openReview();
    await page.waitForTimeout(300); // past the old 100ms header poll
    assert.equal(await menuCount(page), 1);
    await page.close();
  });

  test('puts the same single menu back after a Turbo round trip', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '4' } });
    await goToDashboard(page);
    assert.equal(await menuCount(page), 0);
    await turboVisit(page, '/subjects/review', ALL_IDS);
    assert.equal(await menuCount(page), 1);
    assert.ok(await page.evaluate(() => document.getElementById('level-filter-container').isConnected));
    assert.equal(await dropdownValue(page), '4');
    assert.deepEqual([...(await activeQueue(page))].sort((a, b) => a - b), idsOfLevel(4));
    await page.close();
  });

  test('does not bring the menu back when an inner panel scrolls after leaving reviews', async () => {
    const { page } = await openReview();
    await goToDashboard(page);
    await page.evaluate(() => { document.getElementById('inner-panel').scrollTop = 50; });
    await page.waitForTimeout(50);
    assert.equal(await menuCount(page), 0);
    await page.close();
  });

  test('waits for a late header, and drops the pending insert when the user leaves first', async () => {
    const late = await openReview({ noHeader: true });
    assert.equal(await menuCount(late.page), 0);
    await late.page.evaluate(() => {
      const header = document.createElement('header');
      header.innerHTML = '<a href="/dashboard"><span class="wk-icon--home"></span></a>';
      document.getElementById('scroller').prepend(header);
    });
    await late.page.waitForTimeout(200);
    assert.equal(await menuCount(late.page), 1);
    await late.page.close();

    const leaving = await openReview({ noHeader: true });
    // No header to click and no level selected, so nothing intercepts the visit
    assert.equal(await turboVisit(leaving.page, '/dashboard'), true); // the dashboard does have a header
    await leaving.page.waitForTimeout(300);
    assert.equal(await menuCount(leaving.page), 0);
    await leaving.page.close();
  });

  test('restores the element it made position:relative when the menu moves on', async () => {
    const { page } = await openReview();
    assert.equal(await page.evaluate(() => document.getElementById('level-filter-container').parentElement.id), 'scroller');
    await page.evaluate(() => { document.getElementById('inner-panel').scrollTop = 50; });
    await page.waitForTimeout(50);
    const styles = await page.evaluate(() => ({
      parent: document.getElementById('level-filter-container').parentElement.id,
      scroller: document.getElementById('scroller').style.position
    }));
    assert.deepEqual(styles, { parent: 'inner-panel', scroller: '' });
    await page.close();
  });

  test('empty queue: shows the active level, "All Levels" works, and leaving cleans up', async () => {
    const { page } = await openReview({ queueIds: idsOfLevel(2), storage: { [LEVEL_KEY]: '2' } });
    // WaniKani ends the level-2 session with nothing else left: level 2 is done
    assert.equal(await page.evaluate(() => window.__wk.proposeVisit(location.origin + '/dashboard')), false);
    // ...and the saved level is one with no reviews at all
    await page.evaluate(key => localStorage.setItem(key, '5'), LEVEL_KEY);
    await refresh(page);

    const parked = await page.evaluate(() => {
      const menu = document.getElementById('level-filter-container');
      return {
        message: Boolean(document.getElementById('level-filter-no-items-message')),
        quizHidden: document.body.classList.contains('level-filter-empty-queue'),
        menuParent: menu.parentElement.tagName,
        menuPosition: menu.style.position,
        value: document.getElementById('level-filter-dropdown').value
      };
    });
    assert.deepEqual(parked, { message: true, quizHidden: true, menuParent: 'BODY', menuPosition: 'fixed', value: '5' });

    await page.selectOption('#level-filter-dropdown', 'all');
    await page.waitForTimeout(50);
    assert.equal(await storedLevel(page), null);
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('level-filter-no-items-message'))), false);
    assert.equal(await page.evaluate(() => document.getElementById('level-filter-container').parentElement.id), 'scroller');

    await goToDashboard(page);
    const after = await page.evaluate(() => ({
      menus: document.querySelectorAll('#level-filter-container').length,
      quizHidden: document.body.classList.contains('level-filter-empty-queue')
    }));
    assert.deepEqual(after, { menus: 0, quizHidden: false });
    await page.close();
  });
});

describe('filtering and sorting', () => {
  test('keeps only the selected level, highest SRS first, and cycles the sort', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    let queue = await activeQueue(page);
    assert.deepEqual([...queue].sort((a, b) => a - b), idsOfLevel(3));
    assert.ok(isSorted(srsOrder(queue), 'desc'), `not descending: ${srsOrder(queue)}`);
    assert.equal(await dropdownValue(page), '3');

    await page.click('#level-filter-sort-toggle');
    await page.waitForTimeout(50);
    queue = await activeQueue(page);
    assert.ok(isSorted(srsOrder(queue), 'asc'), `not ascending: ${srsOrder(queue)}`);

    await page.click('#level-filter-sort-toggle');
    await page.waitForTimeout(50);
    assert.deepEqual(await activeQueue(page), idsOfLevel(3), 'no-sort mode keeps the original order');

    await page.selectOption('#level-filter-dropdown', 'all');
    await page.waitForTimeout(50);
    assert.equal((await activeQueue(page)).length, ALL_IDS.length);
    await page.close();
  });

  test("sorts by WaniKani's own SRS stage, not WKOF's cached one", async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' }, staleWkofSrs: true });
    const queue = await activeQueue(page);
    assert.ok(isSorted(srsOrder(queue), 'desc'), `not descending by WaniKani's stage: ${srsOrder(queue)}`);
    await page.close();
  });

  test('switches to the closest level (lower on a tie) when the saved one has no reviews', async () => {
    const queueIds = ALL_IDS.filter(id => Math.ceil(id / 10) !== 3);
    const { page } = await openReview({ queueIds, storage: { [LEVEL_KEY]: '3' } });
    assert.equal(await storedLevel(page), '2');
    assert.equal(await dropdownValue(page), '2');
    assert.deepEqual([...(await activeQueue(page))].sort((a, b) => a - b), idsOfLevel(2));
    assert.equal(await notificationText(page), 'No Level 3 reviews right now. Switched to Level 2 (10 items)');
    await page.close();
  });

  test('calls a level complete once it has been reviewed this session', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '2' } });
    await answer(page, 10);
    await refresh(page);
    assert.equal(await storedLevel(page), '1');
    assert.equal(await notificationText(page), 'Level 2 complete! Switched to Level 1 (10 items)');
    assert.ok(!(await dropdownLevels(page)).includes('2'), 'finished level is no longer offered');
    await page.close();
  });

  test('does not put answered subjects back when the queue is rebuilt', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    const done = await answer(page, 4);
    await page.click('#level-filter-sort-toggle'); // rebuilds the queue
    await page.waitForTimeout(50);
    const queue = await activeQueue(page);
    assert.equal(queue.length, 6);
    assert.ok(done.every(id => !queue.includes(id)), `answered ${done} came back in ${queue}`);
    await page.close();
  });

  test('keeps subjects that left the live queue without WaniKani counting them done', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    await page.evaluate(() => window.__wk.dropUnanswered(2));
    await refresh(page);
    assert.equal((await activeQueue(page)).length, 10);
    await page.close();
  });

  test('loads item data once and does not ask the Queue Manipulator for its own copy', async () => {
    const { page } = await openReview();
    await goToDashboard(page);
    await turboVisit(page, '/subjects/review', ALL_IDS);
    const wk = await page.evaluate(() => ({ getItemsCalls: window.__wk.getItemsCalls, calls: window.__wk.calls }));
    assert.equal(wk.getItemsCalls, 1);
    assert.ok(wk.calls.every(call => !call.options || !call.options.openFramework), JSON.stringify(wk.calls));
    await page.close();
  });

  test('switches itself off, and says so, when item data cannot load', async () => {
    const { page, dialogs } = await harness.openPage({ wkofFails: true, storage: { [LEVEL_KEY]: '3' } });
    await page.waitForTimeout(200);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0], /Failed to load level data/);
    const wk = await page.evaluate(() => ({ calls: window.__wk.calls.length, quizHidden: document.body.classList.contains('level-filter-empty-queue') }));
    assert.deepEqual(wk, { calls: 0, quizHidden: false });
    assert.equal(await menuCount(page), 0);
    await page.close();
  });
});

describe('pages it runs on', () => {
  test('leaves lesson queues alone', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '6' } });
    await goToDashboard(page);
    await page.evaluate(() => { window.__wk.calls = []; });
    await turboVisit(page, '/subject-lessons/start', idsOfLevel(2));
    const result = await page.evaluate(() => ({ calls: window.__wk.calls.length, menus: document.querySelectorAll('#level-filter-container').length }));
    assert.deepEqual(result, { calls: 0, menus: 0 });
    assert.equal(await storedLevel(page), '6');
    await page.close();
  });

  test('leaves recent-mistakes quizzes alone', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '2' } });
    await goToDashboard(page);
    await turboVisit(page, '/recent-mistakes/20/quiz', ALL_IDS);
    assert.equal((await activeQueue(page)).length, ALL_IDS.length);
    assert.equal(await menuCount(page), 0);
    await page.close();
  });

  test('runs on extra study sessions', async () => {
    const { page } = await openReview({ path: '/subjects/extra_study?queue_type=burned_items', storage: { [LEVEL_KEY]: '5' } });
    assert.equal(await menuCount(page), 1);
    assert.deepEqual([...(await activeQueue(page))].sort((a, b) => a - b), idsOfLevel(5));
    await page.close();
  });

  test('does not start on other pages whose path merely contains "/review"', async () => {
    const { page } = await harness.openPage({ path: '/review' });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.__wk.getItemsCalls), 0);
    await page.close();
  });
});

describe('navigation', () => {
  test('switches level instead of leaving when WaniKani ends a filtered session', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    const cancelled = await page.evaluate(() => window.__wk.proposeVisit(location.origin + '/dashboard'));
    assert.equal(cancelled, true);
    assert.equal(await storedLevel(page), '2');
    assert.equal(await dropdownValue(page), '2');
    assert.ok(!(await dropdownLevels(page)).includes('3'));
    assert.equal(await notificationText(page), 'Level 3 complete! Switched to Level 2 (10 items)');
    await page.close();
  });

  test('lets other links that end in "/" through', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    const cancelled = await page.evaluate(() => window.__wk.proposeVisit(location.origin + '/radicals/'));
    assert.equal(cancelled, false);
    assert.equal(await storedLevel(page), '3');
    await page.close();
  });

  test('lets the user leave with the home button', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    await clickHome(page);
    const cancelled = await page.evaluate(() => window.__wk.proposeVisit(location.origin + '/dashboard'));
    assert.equal(cancelled, false);
    assert.equal(await storedLevel(page), '3');
    await page.close();
  });
});

describe('quiz statistics', () => {
  test('"to go" counts down for the selected level', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    await answer(page, 2);
    assert.equal(await remainingCount(page), '8');
    await page.close();
  });

  test('"to go" and finished subjects still work in a session reached by Turbo', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    await goToDashboard(page);
    await turboVisit(page, '/subjects/review', ALL_IDS);
    const done = await answer(page, 3);
    assert.equal(await remainingCount(page), '7');
    await refresh(page);
    const queue = await activeQueue(page);
    assert.equal(queue.length, 7);
    assert.ok(done.every(id => !queue.includes(id)));
    await page.close();
  });
});

describe('back-to-back toggle', () => {
  const toggleState = page => page.evaluate(key => {
    const button = document.getElementById('level-filter-back-to-back-toggle');
    return {
      pressed: button.getAttribute('aria-pressed'),
      title: button.title,
      stored: localStorage.getItem(key),
      writes: window.__wk.orderWrites,
      setting: window.wkQueue.completeSubjectsInOrder
    };
  }, BACK_TO_BACK_KEY);

  test('is off by default and leaves WaniKani\'s setting untouched', async () => {
    const { page } = await openReview();
    const toggle = await toggleState(page);
    assert.equal(toggle.pressed, 'false');
    assert.match(toggle.title, /^Mixed:/);
    assert.deepEqual(toggle.writes, [], 'another script may manage this setting');
    await page.close();
  });

  test('switching it on finishes each item before the next, without rebuilding the queue', async () => {
    const { page } = await openReview({ storage: { [LEVEL_KEY]: '3' } });
    const queueBefore = await activeQueue(page);
    const callsBefore = await page.evaluate(() => window.__wk.calls.length);

    await page.click('#level-filter-back-to-back-toggle');
    await page.waitForTimeout(50);
    const toggle = await toggleState(page);
    assert.equal(toggle.pressed, 'true');
    assert.match(toggle.title, /^Back-to-back:/);
    assert.equal(toggle.stored, 'on');
    assert.deepEqual(toggle.writes, [true]);
    assert.equal(await page.evaluate(() => window.__wk.calls.length), callsBefore, 'the filter did not run again');
    assert.deepEqual(await activeQueue(page), queueBefore);

    await page.click('#level-filter-back-to-back-toggle');
    await page.waitForTimeout(50);
    const off = await toggleState(page);
    assert.equal(off.pressed, 'false');
    assert.equal(off.stored, null);
    assert.deepEqual(off.writes, [true, null], 'handed back rather than forced to false');
    await page.close();
  });

  test('is remembered and applied when a review page opens', async () => {
    const { page } = await openReview({ storage: { [BACK_TO_BACK_KEY]: 'on' } });
    const toggle = await toggleState(page);
    assert.equal(toggle.pressed, 'true');
    assert.equal(toggle.setting, true);
    await page.close();
  });

  test('is handed back when leaving reviews, and applied again on the next session', async () => {
    const { page } = await openReview({ storage: { [BACK_TO_BACK_KEY]: 'on' } });
    await goToDashboard(page);
    assert.equal(await page.evaluate(() => window.wkQueue.completeSubjectsInOrder), null, 'lessons must not inherit it');
    await turboVisit(page, '/subjects/review', ALL_IDS);
    assert.equal(await page.evaluate(() => window.wkQueue.completeSubjectsInOrder), true);
    assert.equal((await toggleState(page)).pressed, 'true');
    await page.close();
  });
});

describe('metadata', () => {
  test('pins the Queue Manipulator to a specific version', () => {
    const require = SCRIPT.match(/^\/\/ @require\s+(\S+)$/m);
    assert.ok(require, 'no @require line');
    assert.match(require[1], /wanikani-queue-manipulator.*[?&]version=\d+$/);
  });
});
