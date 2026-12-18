'use strict';

// Test support: serves a stand-in WaniKani page and loads the userscript into
// it with fake versions of what it talks to - WKOF, the Queue Manipulator
// (`wkQueue`), WaniKani's Stimulus quiz controllers, and Turbo navigation.
//
// The fakes copy the behaviour of the real ones that the script depends on
// (taken from WaniKani Queue Manipulator 1.19):
//   - registering a total-change callback applies it shortly afterwards, and
//     refresh() applies it again;
//   - each application starts from the page's original queue, and nothing
//     leaves that list when a subject is finished, because WaniKani no longer
//     fires didCompleteSubject;
//   - on a Turbo visit the callbacks run during turbo:before-render,
//     asynchronously and while the outgoing page is still in the document.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const SCRIPT_PATH = path.join(__dirname, '..', '..', 'wanikani-level-filter.user.js');
const SCRIPT = fs.readFileSync(SCRIPT_PATH, 'utf8');

const SHELL = `<!DOCTYPE html><html><head><style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  #scroller { height: 100vh; overflow-y: auto; }
  #inner-panel { height: 80px; overflow-y: auto; }
</style></head><body></body></html>`;

// Subjects 1-60: level = ceil(id / 10), so 10 subjects on each of levels 1-6.
const ALL_IDS = Array.from({ length: 60 }, (_, i) => i + 1);
const idsOfLevel = level => ALL_IDS.filter(id => Math.ceil(id / 10) === level);
// The SRS stage WaniKani puts on the review page for a subject
const wkSrsOf = id => (id % 8) + 1;

/**
 * Runs in the page before any of its scripts. Must be self-contained.
 * @param {Object} opts - See openPage
 */
function installWaniKaniMocks(opts) {
  const levelOf = id => Math.ceil(id / 10);
  const wkSrsOf = id => (id % 8) + 1;
  // WKOF's cached SRS stage: the same, or deliberately stale (reversed)
  const wkofSrsOf = id => (opts.staleWkofSrs ? 9 - wkSrsOf(id) : wkSrsOf(id));

  const wk = {
    getItemsCalls: 0,
    calls: [], // Every time the Queue Manipulator ran a registered callback
    activeQueue: null, // Ids of the queue last installed into the quiz
    page: { originalIds: [] }
  };
  window.__wk = wk;

  // ---- WKOF
  const items = [];
  for (let id = 1; id <= 60; id++) {
    items.push({
      id,
      data: { level: levelOf(id) },
      assignments: { srs_stage: wkofSrsOf(id), available_at: new Date(Date.now() - 60000).toISOString() }
    });
  }
  window.wkof = {
    include() {},
    ready() { return Promise.resolve(); },
    ItemData: {
      get_items() {
        wk.getItemsCalls++;
        return new Promise((resolve, reject) => setTimeout(() => {
          if (opts.wkofFails) {
            reject(new Error('offline'));
          } else {
            resolve(items);
          }
        }, 5));
      }
    }
  };

  // ---- Stimulus: controllers hang off their elements
  window.Stimulus = {
    getControllerForElementAndIdentifier(element, name) {
      return (element && element.__controllers && element.__controllers[name]) || null;
    }
  };

  // ---- Page bodies
  const HEADER = '<header><a href="/dashboard"><span class="wk-icon--home"></span></a></header>';
  const REVIEW_HTML = (withHeader) => `
    <div id="scroller">
      ${withHeader ? HEADER : ''}
      <div class="quiz" style="height: 3000px">
        <div class="quiz-statistics" data-controller="quiz-statistics">
          <span data-quiz-statistics-target="completeCount">0</span>
          <span data-quiz-statistics-target="remainingCount">0</span>
        </div>
        <div id="quiz-queue" data-controller="quiz-queue"></div>
        <div id="inner-panel"><div style="height: 400px">panel</div></div>
      </div>
    </div>`;
  const OTHER_HTML = `
    <div id="scroller">
      ${HEADER}
      <div id="inner-panel"><div style="height: 400px">panel</div></div>
    </div>`;

  function stateFor(pathname) {
    if (pathname.startsWith('/subjects/review')) return 'review';
    if (pathname.startsWith('/subjects/extra_study') || /\/recent-mistakes\/.*quiz/.test(pathname)) return 'extraStudy';
    if (pathname.startsWith('/subject-lessons')) return 'lesson';
    return 'other';
  }

  function installLiveQueue(root, ids) {
    const queueElement = root.querySelector('#quiz-queue');
    if (!queueElement) {
      return;
    }
    queueElement.__controllers['quiz-queue'].quizQueue = {
      activeQueue: ids.slice(0, 10).map(id => ({ id })),
      backlogQueue: ids.slice(10).map(id => ({ id })),
      remainingIds: []
    };
    root.querySelector('[data-quiz-statistics-target="remainingCount"]').textContent = String(ids.length);
  }

  function buildBody(pathname, queueIds, { withHeader = true } = {}) {
    const body = document.createElement('body');
    const isQuiz = stateFor(pathname) === 'review' || stateFor(pathname) === 'extraStudy';
    body.innerHTML = isQuiz ? REVIEW_HTML(withHeader) : OTHER_HTML;
    const queueElement = body.querySelector('#quiz-queue');
    if (queueElement) {
      queueElement.__controllers = { 'quiz-queue': { quizQueue: null } };
      installLiveQueue(body, queueIds); // WaniKani's own (unmanipulated) queue
    }
    wk.page = { originalIds: queueIds.slice() };
    return body;
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.body.replaceWith(buildBody(location.pathname, opts.queueIds || [], { withHeader: !opts.noHeader }));
  });

  // ---- Queue Manipulator
  const manipulations = [];
  const wrap = id => Object.freeze({
    id,
    get srs() { return wkSrsOf(id); },
    // Only filled when a callback asked for openFramework (as in the library)
    get item() {
      return manipulations.some(m => m.options && m.options.openFramework)
        ? structuredClone(items[id - 1])
        : undefined;
    }
  });

  function apply(root) {
    const state = stateFor(location.pathname);
    if (state === 'other') {
      return;
    }
    let queue = wk.page.originalIds.map(wrap);
    for (const m of manipulations) {
      if (!m.pages.includes(state)) {
        continue;
      }
      wk.calls.push({ state, options: m.options === undefined ? null : m.options });
      queue = m.callback([...queue], { on: state }) || queue;
    }
    if (state !== 'lesson') {
      wk.activeQueue = queue.map(q => q.id);
      installLiveQueue(root, wk.activeQueue);
    }
  }

  function register(callback, options, pages) {
    manipulations.push({ callback, options, pages });
    setTimeout(() => apply(document.body), 10);
    return { remove() {} };
  }

  const ALL_PAGES = ['lesson', 'lessonQuiz', 'review', 'extraStudy'];
  window.wkQueue = {
    on: (...pages) => ({
      addTotalChange: (callback, options) =>
        register(callback, options, pages.flatMap(p => p.split(',')).map(p => p.trim()))
    }),
    addTotalChange: (callback, options) => register(callback, options, ALL_PAGES),
    refresh: () => new Promise(resolve => setTimeout(() => {
      apply(document.body);
      resolve();
    }, 10))
  };

  // WaniKani's "finish each subject before the next" quiz setting. Like the
  // library, a write re-applies the current queue without running callbacks.
  let completeSubjectsInOrder = null;
  wk.orderWrites = [];
  Object.defineProperty(window.wkQueue, 'completeSubjectsInOrder', {
    get: () => completeSubjectsInOrder,
    set: (value) => {
      completeSubjectsInOrder = value;
      wk.orderWrites.push(value);
    }
  });

  // Like the library: re-apply for the incoming page, asynchronously, before
  // Turbo swaps it in.
  document.addEventListener('turbo:before-render', (event) => {
    event.detail.pending = Promise.resolve().then(() => apply(event.detail.newBody));
  });

  // ---- Helpers for the tests

  function liveQuizQueue() {
    return document.querySelector('#quiz-queue').__controllers['quiz-queue'].quizQueue;
  }

  // The user finishes the first `count` subjects in the active queue:
  // WaniKani drops them from its live queue and bumps its completed counter.
  wk.answer = (count) => {
    const quizQueue = liveQuizQueue();
    const done = quizQueue.activeQueue.splice(0, count).map(s => s.id);
    while (quizQueue.activeQueue.length < 10 && quizQueue.backlogQueue.length) {
      quizQueue.activeQueue.push(quizQueue.backlogQueue.shift());
    }
    const completed = document.querySelector('[data-quiz-statistics-target="completeCount"]');
    completed.textContent = String(Number(completed.textContent) + done.length);
    window.dispatchEvent(new Event('didAnswerQuestion'));
    window.dispatchEvent(new Event('willShowNextQuestion'));
    return done;
  };

  // Subjects leave the live queue without being finished (e.g. wrap-up)
  wk.dropUnanswered = (count) => liveQuizQueue().backlogQueue.splice(0, count).map(s => s.id);

  // Fire turbo:before-visit alone; returns whether the visit was cancelled
  wk.proposeVisit = (url) => {
    const event = new CustomEvent('turbo:before-visit', { cancelable: true, bubbles: true, detail: { url } });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  };

  // A whole Turbo visit: before-visit, URL change, before-render (with the
  // Queue Manipulator re-applying), body swap, render, load.
  wk.turboVisit = async (pathname, queueIds = []) => {
    if (wk.proposeVisit(location.origin + pathname)) {
      return false;
    }
    history.pushState({}, '', pathname);
    const newBody = buildBody(pathname, queueIds);
    const beforeRender = new CustomEvent('turbo:before-render', { bubbles: true, cancelable: true, detail: { newBody } });
    document.dispatchEvent(beforeRender);
    await beforeRender.detail.pending;
    document.body.replaceWith(newBody);
    document.dispatchEvent(new Event('turbo:render', { bubbles: true }));
    document.dispatchEvent(new Event('turbo:load', { bubbles: true }));
    return true;
  };
}

function setStorage(storage) {
  for (const [key, value] of Object.entries(storage)) {
    localStorage.setItem(key, value);
  }
}

/**
 * Start the stand-in site and a browser. Call close() when done.
 */
async function startHarness() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(SHELL);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  /**
   * Open a page and load the userscript into it.
   * @param {Object} [options]
   * @param {string} [options.path] - Page to open (default: a review session)
   * @param {number[]} [options.queueIds] - The session's review queue
   * @param {Object} [options.storage] - localStorage to start with
   * @param {boolean} [options.noHeader] - Leave the header out of the first page
   * @param {boolean} [options.staleWkofSrs] - Make WKOF's SRS stages disagree
   * @param {boolean} [options.wkofFails] - Make loading item data fail
   */
  async function openPage(options = {}) {
    const { path: pagePath = '/subjects/review', storage = {}, ...mockOptions } = options;
    if (!mockOptions.queueIds) {
      mockOptions.queueIds = ALL_IDS;
    }
    const page = await browser.newPage();
    const dialogs = [];
    const errors = [];
    page.on('dialog', dialog => {
      dialogs.push(dialog.message());
      dialog.dismiss();
    });
    page.on('pageerror', error => errors.push(error));
    await page.addInitScript(setStorage, storage);
    await page.addInitScript(installWaniKaniMocks, mockOptions);
    await page.goto(origin + pagePath);
    await page.addScriptTag({ content: SCRIPT });
    return { page, dialogs, errors };
  }

  async function close() {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }

  return { openPage, close, origin };
}

module.exports = { startHarness, SCRIPT, ALL_IDS, idsOfLevel, wkSrsOf };
