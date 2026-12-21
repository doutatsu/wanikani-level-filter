'use strict';

// Test support: like wanikani-mock.js, but the page runs the real WaniKani
// Queue Manipulator (the pinned 1.19, vendored in tests/vendor) instead of a
// stand-in, loaded together with the userscript the way a userscript manager
// handles its @require. WaniKani's own pieces are faked:
//   - Stimulus: a quiz-queue and a quiz-statistics controller, created for an
//     element only while it is in the document, as the real Stimulus does;
//   - the review page's queue data (subjects, ids with SRS stages) and the
//     /subjects/review/items endpoint the library fetches subjects from;
//   - Turbo navigation, with either of WaniKani's render styles: replacing
//     the body, or morphing the current body in place. Morphing moves the new
//     page's unmatched nodes into the live page and leaves its matched ones
//     behind in the (never inserted) new body.
// The pages are served at https://www.wanikani.com - the library only acts on
// wanikani.com URLs - by intercepting the browser's requests, so nothing ever
// reaches the real site.

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const USERSCRIPT = fs.readFileSync(path.join(ROOT, 'wanikani-level-filter.user.js'), 'utf8');
const QUEUE_MANIPULATOR = fs.readFileSync(path.join(ROOT, 'tests', 'vendor', 'wanikani-queue-manipulator-1.19.user.js'), 'utf8');
// What a userscript manager runs: the @require first, then the script
const INJECTED = `${QUEUE_MANIPULATOR}\n;\n${USERSCRIPT}`;

const SHELL = `<!DOCTYPE html><html><head><style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  #scroller { height: 100vh; overflow-y: auto; }
</style></head><body></body></html>`;

const ALL_IDS = Array.from({ length: 60 }, (_, i) => i + 1);
const subjectJson = id => ({ id, subject_category: 'Vocabulary', characters: `語${id}` });

/** Runs in the page before any of its scripts. Must be self-contained. */
function installWaniKani(opts) {
  const levelOf = id => Math.ceil(id / 10);
  const srsOf = id => (id % 8) + 1;
  const wk = { page: null };
  window.__wk = wk;

  // ---- WKOF (only item data is used)
  const items = [];
  for (let id = 1; id <= 60; id++) {
    items.push({ id, data: { level: levelOf(id) }, assignments: { srs_stage: srsOf(id) } });
  }
  window.wkof = {
    include() {},
    ready() { return Promise.resolve(); },
    ItemData: { get_items: () => new Promise(resolve => setTimeout(() => resolve(items), 5)) }
  };

  // ---- Stimulus
  function createController(name, element) {
    if (name === 'quiz-queue') {
      const target = t => element.querySelector(`[data-quiz-queue-target="${t}"]`);
      const subjects = JSON.parse(target('subjects').textContent);
      const ids = JSON.parse(target('subjectIdsWithSRS').textContent).subject_ids_with_srs_info.map(s => s[0]);
      return {
        quizQueue: {
          maxActiveQueueSize: 10,
          activeQueue: subjects.slice(0, 10),
          backlogQueue: [],
          remainingIds: ids.slice(10),
          totalItems: ids.length,
          completeSubjectsInOrder: false,
          questionOrder: null,
          updateQuizProgress() {},
          nextItem() {}
        }
      };
    }
    if (name === 'quiz-statistics') {
      return { remainingCount: 0 };
    }
    return null;
  }
  window.Stimulus = {
    getControllerForElementAndIdentifier(element, name) {
      if (!element || !element.isConnected) {
        return null; // Stimulus only connects controllers to elements on the page
      }
      element.__controllers = element.__controllers || {};
      if (!(name in element.__controllers)) {
        element.__controllers[name] = createController(name, element);
      }
      return element.__controllers[name];
    }
  };

  // ---- Pages
  const HEADER = '<header><a href="/dashboard"><span class="wk-icon--home"></span></a></header>';
  function reviewHtml(ids) {
    const subjects = JSON.stringify(ids.slice(0, 10).map(id => ({ id, subject_category: 'Vocabulary', characters: `語${id}` })));
    const withSrs = JSON.stringify({ subject_ids_with_srs_info: ids.map(id => [id, srsOf(id), 1]) });
    return `
      <div id="scroller">
        ${HEADER}
        <div class="quiz" style="height: 3000px">
          <div class="character-header character-header--vocabulary"></div>
          <div class="quiz-statistics" data-controller="quiz-statistics">
            <span data-quiz-statistics-target="completeCount">0</span>
            <span data-quiz-statistics-target="remainingCount">${ids.length}</span>
          </div>
          <div id="quiz-queue" data-controller="quiz-queue">
            <script type="application/json" data-quiz-queue-target="subjects">${subjects}</script>
            <script type="application/json" data-quiz-queue-target="subjectIdsWithSRS">${withSrs}</script>
          </div>
        </div>
      </div>`;
  }
  const DASHBOARD_HTML = `<div id="scroller">${HEADER}<div class="dashboard">dashboard</div></div>`;

  function buildBody(pathname, ids) {
    const body = document.createElement('body');
    body.innerHTML = pathname.startsWith('/subjects/review') ? reviewHtml(ids) : DASHBOARD_HTML;
    return body;
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.body.replaceWith(buildBody(location.pathname, opts.queueIds || []));
  });

  // Like idiomorph: a new node that matches a live one is merged into the live
  // node and stays behind in the new tree; anything without a match moves over.
  function morphChildren(liveParent, newParent) {
    const live = [...liveParent.children];
    const result = [];
    for (const node of [...newParent.children]) {
      const match = live.find(candidate => !result.includes(candidate) &&
        candidate.tagName === node.tagName && candidate.id === node.id &&
        (node.id || candidate.className === node.className));
      if (match) {
        morphChildren(match, node);
        result.push(match);
      } else {
        result.push(node);
      }
    }
    liveParent.replaceChildren(...result);
  }

  // ---- Helpers for the tests

  function turboEvent(name, detail, cancelable = false) {
    const event = new CustomEvent(name, { bubbles: true, cancelable, detail });
    document.documentElement.dispatchEvent(event);
    return event;
  }

  // A Turbo visit, rendered by replacing the body or by morphing it.
  wk.turboVisit = async (pathname, ids = [], render = 'replace') => {
    const url = location.origin + pathname;
    if (turboEvent('turbo:before-visit', { url }, true).defaultPrevented) {
      return false;
    }
    turboEvent('turbo:visit', { url, action: 'advance' });
    history.pushState({}, '', pathname);
    const newBody = buildBody(pathname, ids);
    let resume;
    const resumed = new Promise(resolve => { resume = resolve; });
    const beforeRender = turboEvent('turbo:before-render', { newBody, resume, renderMethod: render }, true);
    if (beforeRender.defaultPrevented) {
      await resumed; // The Queue Manipulator holds the render while it applies
    }
    if (render === 'morph') {
      morphChildren(document.body, newBody);
    } else {
      document.body.replaceWith(newBody);
    }
    turboEvent('turbo:render', { renderMethod: render });
    turboEvent('turbo:load', { url });
    return true;
  };

  wk.clickHome = () => {
    const link = document.querySelector('header a');
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
  };

  function quizQueue() {
    const element = document.querySelector('[data-controller~="quiz-queue"]');
    const controller = window.Stimulus.getControllerForElementAndIdentifier(element, 'quiz-queue');
    return controller && controller.quizQueue;
  }

  // Ids in WaniKani's live quiz queue, in order
  wk.liveIds = () => {
    const queue = quizQueue();
    return queue
      ? [...queue.activeQueue.map(s => s.id), ...queue.backlogQueue.map(s => s.id), ...queue.remainingIds]
      : null;
  };

  wk.completeSubjectsInOrder = () => {
    const queue = quizQueue();
    return queue ? queue.completeSubjectsInOrder : null;
  };

  // The user finishes the first `count` subjects in the active queue
  wk.answer = (count) => {
    const queue = quizQueue();
    const done = queue.activeQueue.splice(0, count).map(s => s.id);
    const completed = document.querySelector('[data-quiz-statistics-target="completeCount"]');
    completed.textContent = String(Number(completed.textContent) + done.length);
    window.dispatchEvent(new Event('willShowNextQuestion'));
    return done;
  };
}

function setStorage(storage) {
  for (const [key, value] of Object.entries(storage)) {
    localStorage.setItem(key, value);
  }
}

const ORIGIN = 'https://www.wanikani.com';

async function startRealHarness() {
  const browser = await chromium.launch();
  const context = await browser.newContext();
  // Answer every request locally; anything else is refused
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      return route.abort();
    }
    if (url.pathname === '/subjects/review/items') {
      const ids = (url.searchParams.get('ids') || '').split('-').filter(Boolean).map(Number);
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(ids.map(subjectJson)) });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: SHELL });
  });

  /**
   * Open a page with the Queue Manipulator and the userscript loaded.
   * @param {Object} [options]
   * @param {string} [options.path] - Page to open (default: the dashboard)
   * @param {number[]} [options.queueIds] - The review queue, for a review page
   * @param {Object} [options.storage] - localStorage to start with
   */
  async function openPage({ path: pagePath = '/dashboard', storage = {}, queueIds = ALL_IDS } = {}) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.addInitScript(setStorage, storage);
    await page.addInitScript(installWaniKani, { queueIds });
    await page.goto(ORIGIN + pagePath);
    await page.addScriptTag({ content: INJECTED });
    return { page, errors };
  }

  async function close() {
    await browser.close();
  }

  return { openPage, close };
}

module.exports = { startRealHarness, ALL_IDS };
