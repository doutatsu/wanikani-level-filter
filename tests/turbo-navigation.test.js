'use strict';

// Turbo navigation against the real Queue Manipulator (see
// support/real-queue-manipulator.js). Run with: npm test

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startRealHarness, ALL_IDS } = require('./support/real-queue-manipulator');

const LEVEL_KEY = 'wk-level-filter-selection';
const BACK_TO_BACK_KEY = 'wk-level-filter-back-to-back';
const levelOf = id => Math.ceil(id / 10);

let harness;
before(async () => {
  harness = await startRealHarness();
});
after(async () => {
  await harness.close();
});

async function turboVisit(page, pathname, ids, render) {
  const visited = await page.evaluate(([p, i, r]) => window.__wk.turboVisit(p, i, r), [pathname, ids, render]);
  assert.equal(visited, true, `visit to ${pathname} was cancelled`);
}

/** Wait for the menu, or fail with what the page logged. */
async function expectMenu(page, errors) {
  try {
    await page.waitForSelector('#level-filter-container', { timeout: 2000 });
  } catch (error) {
    assert.fail(`no menu; page errors: ${JSON.stringify(errors)}`);
  }
  await page.waitForTimeout(50);
}

const liveIds = page => page.evaluate(() => window.__wk.liveIds());
const menuCount = page => page.evaluate(() => document.querySelectorAll('#level-filter-container').length);

for (const render of ['morph', 'replace']) {
  describe(`Turbo navigation, ${render} render`, () => {
    test('opening reviews from the dashboard shows the menu and filters the queue', async () => {
      const { page, errors } = await harness.openPage({ storage: { [LEVEL_KEY]: '3' } });
      await page.waitForTimeout(100);
      await turboVisit(page, '/subjects/review', ALL_IDS, render);
      await expectMenu(page, errors);

      const ids = await liveIds(page);
      assert.equal(ids.length, 10);
      assert.ok(ids.every(id => levelOf(id) === 3), `not filtered to level 3: ${ids}`);
      assert.equal(await menuCount(page), 1);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a second session in the same tab works too', async () => {
      const { page, errors } = await harness.openPage({ path: '/subjects/review', storage: { [LEVEL_KEY]: '4' } });
      await expectMenu(page, errors);
      await page.evaluate(() => window.__wk.clickHome());
      await turboVisit(page, '/dashboard', [], render);
      await page.waitForTimeout(100);
      assert.equal(await menuCount(page), 0);

      await turboVisit(page, '/subjects/review', ALL_IDS, render);
      await expectMenu(page, errors);
      const ids = await liveIds(page);
      assert.ok(ids.length === 10 && ids.every(id => levelOf(id) === 4), `not filtered to level 4: ${ids}`);
      assert.equal(await menuCount(page), 1);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('answered items stay out when the library rebuilds the queue', async () => {
      const { page, errors } = await harness.openPage({ storage: { [LEVEL_KEY]: '3' } });
      await page.waitForTimeout(100);
      await turboVisit(page, '/subjects/review', ALL_IDS, render);
      await expectMenu(page, errors);

      const done = await page.evaluate(() => window.__wk.answer(3));
      await page.click('#level-filter-sort-toggle'); // rebuilds the queue from the original list
      await page.waitForTimeout(200);
      const ids = await liveIds(page);
      assert.equal(ids.length, 7);
      assert.ok(done.every(id => !ids.includes(id)), `answered ${done} came back in ${ids}`);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('back-to-back reaches WaniKani\'s quiz queue', async () => {
      const { page, errors } = await harness.openPage({ storage: { [LEVEL_KEY]: '3', [BACK_TO_BACK_KEY]: 'on' } });
      await page.waitForTimeout(100);
      await turboVisit(page, '/subjects/review', ALL_IDS, render);
      await expectMenu(page, errors);
      assert.equal(await page.evaluate(() => window.__wk.completeSubjectsInOrder()), true);

      await page.click('#level-filter-back-to-back-toggle');
      await page.waitForTimeout(200);
      assert.ok(!(await page.evaluate(() => window.__wk.completeSubjectsInOrder())), 'still back-to-back after switching off');
      assert.deepEqual(errors, []);
      await page.close();
    });
  });
}
