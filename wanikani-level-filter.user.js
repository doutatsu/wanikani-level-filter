// ==UserScript==
// @name         WaniKani Level Filter
// @namespace    wanikani-level-filter
// @description  Filter reviews by level during active review sessions
// @version      1.8.1
// @author       doutatsu
// @match        https://www.wanikani.com/*
// @match        https://preview.wanikani.com/*
// @require      https://greasyfork.org/scripts/462049-wanikani-queue-manipulator/code/WaniKani%20Queue%20Manipulator.user.js?version=1673570
// @grant        none
// @license      MIT
// ==/UserScript==

(function() {
  'use strict';

  // ============================================
  // SECTION 1: CONSTANTS & CONFIGURATION
  // ============================================
  const STORAGE_KEY = 'wk-level-filter-selection';
  const SORT_STORAGE_KEY = 'wk-level-filter-sort-direction';
  const SORT_DESC = 'desc'; // Highest SRS stage first (default)
  const SORT_ASC = 'asc';   // Lowest SRS stage first
  const SORT_NONE = 'none'; // No sorting - keep the queue's original order
  // Toggle button label/tooltip per mode; tooltips describe the next click.
  // Declaration order doubles as the cycle order (see SORT_CYCLE below), so
  // every mode necessarily has a label.
  const SORT_LABELS = {
    [SORT_DESC]: {
      text: 'SRS ↓',
      title: 'Sorting by SRS: highest first (click for lowest first)'
    },
    [SORT_ASC]: {
      text: 'SRS ↑',
      title: 'Sorting by SRS: lowest first (click to disable sorting)'
    },
    [SORT_NONE]: {
      text: 'SRS —',
      title: 'No SRS sorting: original order (click for highest first)'
    }
  };
  // Order the toggle button cycles through on each click, derived from
  // SORT_LABELS so the two can never drift apart.
  const SORT_CYCLE = Object.keys(SORT_LABELS);
  const BACK_TO_BACK_STORAGE_KEY = 'wk-level-filter-back-to-back';
  // Tooltip per state of the back-to-back toggle; like the sort labels, each
  // also says what the next click will do.
  const BACK_TO_BACK_TITLES = {
    on: 'Back-to-back: finish each item\'s meaning and reading before the next item (click to mix items)',
    off: 'Mixed: questions from different items can alternate (click to finish each item back-to-back)'
  };
  const HEADER_CHECK_INTERVAL = 100; // ms
  const HEADER_TIMEOUT = 5000; // ms
  const EMPTY_QUEUE_CLASS = 'level-filter-empty-queue';
  const NOTIFICATION_CLASS = 'level-filter-notification';

  const UI_IDS = {
    container: 'level-filter-container',
    dropdown: 'level-filter-dropdown',
    sortToggle: 'level-filter-sort-toggle',
    backToBackToggle: 'level-filter-back-to-back-toggle',
    noItemsMessage: 'level-filter-no-items-message'
  };

  const STYLES = {
    // Only the container is styled inline, because its positioning is swapped
    // at runtime (absolute inside the scroll container vs fixed while the quiz
    // is hidden). Everything else lives in UI_CSS so that hover/active/focus
    // rules are not outranked by inline styles.
    // Radius is concentric with the controls inside it: 6px inner + 4px of
    // vertical padding = 10px outer.
    containerBase: `
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      background: rgba(0, 0, 0, 0.6);
      border-radius: 10px;
      box-shadow:
        0 1px 2px oklch(0 0 0 / 0.24),
        0 4px 12px oklch(0 0 0 / 0.16);
    `,
    containerAbsolute: `
      position: absolute;
      top: 50px;
      left: 10px;
      z-index: 1000;
    `,
    // Used only while the quiz subtree is hidden (empty queue): there is nothing
    // to scroll then, and the menu has to sit outside that subtree to stay
    // visible, so pinning it to the viewport is the right behaviour.
    containerFixed: `
      position: fixed;
      top: 50px;
      left: 10px;
      z-index: 100001;
    `,
    noItemsMessage: `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      background: white;
      padding: 30px;
      border-radius: 12px;
      z-index: 100000;
      max-width: 500px;
      text-align: center;
      box-shadow:
        0 0 0 1px oklch(0.75 0.15 85 / 0.9),
        0 2px 4px oklch(0 0 0 / 0.08),
        0 12px 32px oklch(0 0 0 / 0.18);
    `,
    notification: `
      position: fixed;
      top: 20px;
      left: 50%;
      transform: translate(-50%, 0);
      background: #4a90e2;
      color: white;
      padding: 12px 24px;
      border-radius: 8px;
      z-index: 100000;
      font-size: 14px;
      font-weight: 500;
      box-shadow:
        0 1px 2px oklch(0 0 0 / 0.16),
        0 8px 24px oklch(0 0 0 / 0.18);
      animation: wkLevelFilterSlideDown 0.24s cubic-bezier(0.2, 0, 0, 1);
    `
  };

  const EMPTY_QUEUE_CSS = `
    /* Hide quiz interface when no items are available */
    body.${EMPTY_QUEUE_CLASS} .quiz {
      display: none !important;
    }

    /* Hide the completion/wrap-up screens when filtering */
    body.${EMPTY_QUEUE_CLASS} turbo-frame#quiz {
      display: none !important;
    }

    /* Ensure the message is visible */
    body.${EMPTY_QUEUE_CLASS} #${UI_IDS.noItemsMessage} {
      display: block !important;
    }

    @keyframes wkLevelFilterSlideDown {
      from { opacity: 0; transform: translate(-50%, -10px); }
      to { opacity: 1; transform: translate(-50%, 0); }
    }

    @keyframes wkLevelFilterSlideUp {
      from { opacity: 1; transform: translate(-50%, 0); }
      to { opacity: 0; transform: translate(-50%, -10px); }
    }
  `;

  // Styling for the menu's controls. Kept in a stylesheet rather than inline so
  // that :hover/:active/:focus-visible can actually take effect - an inline
  // style would outrank them - and scoped by id + parent id so WaniKani's own
  // form styling does not win on specificity.
  const UI_CSS = `
    #${UI_IDS.container} label {
      color: #fff;
      font-size: 12px;
      font-weight: 500;
      /* Nudge off the pill's left edge so it is optically centred against the
         control to its right, which carries a 1px ring of its own. */
      padding-left: 1px;
    }

    #${UI_IDS.container} #${UI_IDS.dropdown},
    #${UI_IDS.container} #${UI_IDS.sortToggle},
    #${UI_IDS.container} #${UI_IDS.backToBackToggle} {
      margin: 0;
      font-size: 11px;
      line-height: 1;
      color: #1a1a1a;
      background: #fff;
      border: 0;
      border-radius: 6px;
      cursor: pointer;
      /* Elevation, not structure: a hairline ring plus a soft drop shadow,
         both transparent so they sit correctly on any backdrop. */
      box-shadow:
        0 0 0 1px oklch(0 0 0 / 0.14),
        0 1px 2px oklch(0 0 0 / 0.12);
      transition-property: background-color, box-shadow, scale;
      transition-duration: 120ms;
      transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
    }

    #${UI_IDS.container} #${UI_IDS.dropdown} {
      padding: 4px 6px;
      min-width: 100px;
    }

    #${UI_IDS.container} #${UI_IDS.sortToggle},
    #${UI_IDS.container} #${UI_IDS.backToBackToggle} {
      padding: 4px 8px;
      white-space: nowrap;
      text-align: center;
    }

    #${UI_IDS.container} #${UI_IDS.sortToggle} {
      /* Hold a constant width across "SRS ↓" / "SRS ↑" / "SRS —" so cycling the
         mode does not resize the pill under the pointer. */
      min-width: 58px;
    }

    #${UI_IDS.container} #${UI_IDS.dropdown}:hover,
    #${UI_IDS.container} #${UI_IDS.sortToggle}:hover,
    #${UI_IDS.container} #${UI_IDS.backToBackToggle}:hover {
      background: #f2f2f2;
      box-shadow:
        0 0 0 1px oklch(0 0 0 / 0.2),
        0 1px 3px oklch(0 0 0 / 0.16);
    }

    /* Tactile press. Only the buttons: a native select opens its popup on
       pointer-down, so scaling it would animate against the open menu. */
    #${UI_IDS.container} #${UI_IDS.sortToggle}:active,
    #${UI_IDS.container} #${UI_IDS.backToBackToggle}:active {
      background: #e8e8e8;
      scale: 0.96;
    }

    /* Back-to-back switched on: filled with the focus ring's blue, so the on
       state reads at a glance against the dark pill. */
    #${UI_IDS.container} #${UI_IDS.backToBackToggle}[aria-pressed="true"] {
      color: #fff;
      background: oklch(0.55 0.17 255);
      box-shadow:
        0 0 0 1px oklch(0 0 0 / 0.2),
        0 1px 2px oklch(0 0 0 / 0.12);
    }

    #${UI_IDS.container} #${UI_IDS.backToBackToggle}[aria-pressed="true"]:hover {
      background: oklch(0.5 0.17 255);
    }

    #${UI_IDS.container} #${UI_IDS.backToBackToggle}[aria-pressed="true"]:active {
      background: oklch(0.45 0.17 255);
    }

    #${UI_IDS.container} #${UI_IDS.dropdown}:focus-visible,
    #${UI_IDS.container} #${UI_IDS.sortToggle}:focus-visible,
    #${UI_IDS.container} #${UI_IDS.backToBackToggle}:focus-visible {
      outline: none;
      box-shadow:
        0 0 0 1px oklch(0 0 0 / 0.2),
        0 0 0 3px oklch(0.62 0.19 255 / 0.65);
    }

    @media (prefers-reduced-motion: reduce) {
      #${UI_IDS.container} #${UI_IDS.dropdown},
      #${UI_IDS.container} #${UI_IDS.sortToggle},
      #${UI_IDS.container} #${UI_IDS.backToBackToggle} {
        transition-duration: 1ms;
      }
      #${UI_IDS.container} #${UI_IDS.sortToggle}:active,
      #${UI_IDS.container} #${UI_IDS.backToBackToggle}:active {
        scale: 1;
      }
      .${NOTIFICATION_CLASS} {
        animation: none !important;
      }
    }
  `;

  // ============================================
  // SECTION 2: GLOBAL STATE
  // ============================================
  const state = {
    // Item data, loaded once per page (see loadItemData). Levels never change;
    // the SRS stages are only a fallback for WaniKani's own (see getQueueItemSrs).
    itemDataPromise: null,
    subjectLevelMap: {}, // Map of subject_id -> level
    subjectSrsMap: {}, // Map of subject_id -> srs_stage
    // The menu and its level <select>. Kept even while Turbo has detached the
    // menu, so the same one is put back instead of a second being built.
    menuContainer: null,
    dropdown: null,
    // Interval id while the menu is waiting for the page header to appear
    menuInsertTimer: null,
    initialized: false,
    // Per-level item counts of the current queue (updated on each filter call)
    currentQueueLevelCounts: {},
    // Subjects finished this session (see SECTION 6.5). The Queue Manipulator
    // rebuilds the queue from the session's original list and relies on
    // WaniKani's didCompleteSubject event to leave finished subjects out, but
    // WaniKani no longer fires that event, so we drop them ourselves.
    finishedSubjects: new Set(),
    // The subject ids we last handed WaniKani, and its completed counter at that
    // moment, to work out which of them have been finished since.
    handedToQuiz: null,
    completedAtHandoff: null,
    // Levels finished this session. A backstop for when finishedSubjects cannot
    // be confirmed: the queue then still lists subjects the user has already
    // answered, so a level's queue count never reaching zero is not evidence it
    // still has work. Without this, a finished level stays in the dropdown and
    // the auto-switch sends the user back round to it.
    exhaustedLevels: new Set(),
    // Quiz-statistics tracking (see SECTION 10.5). sessionLevelSubjects maps a
    // level to the Set of subject ids seen in the queue at any point this
    // session, so its size is that level's session total.
    sessionLevelSubjects: {},
    // How many of each level's subjects were done as of the last queue
    // reconciliation (any previously seen id missing from a fresh queue must
    // be finished), plus WaniKani's own completed counter at that same moment.
    // The difference between that counter and its current value is how many
    // subjects have been finished since, which keeps "to go" moving between
    // reconciliations.
    reconciledBaseByLevel: {},
    nativeCompletedAtReconcile: null,
    statsListenersRegistered: false,
    // Scroll container we forced to position:relative, so cleanup can undo it
    patchedScrollContainer: null,
    // Menu anchoring: whether the empty-queue state has parked the menu on
    // <body>, and where to put it back afterwards.
    emptyQueueLayout: false,
    menuParentBeforeEmptyQueue: null,
    scrollWatchAttached: false,
    // Track if user intentionally clicked home button
    userClickedHome: false,
    // The wkQueue our filter is registered with, so Turbo navigation does not
    // register it twice
    queueFilterOwner: null,
    // Whether we have switched on back-to-back (the Queue Manipulator's
    // completeSubjectsInOrder), so it is handed back when we switch it off or
    // the user leaves reviews
    backToBackApplied: false,
    // The <body> Turbo is rendering, from turbo:before-render until
    // turbo:render (see releaseLeftoverTurboBody)
    turboNewBody: null
  };

  // ============================================
  // SECTION 3: WKOF CHECK
  // ============================================
  if (typeof wkof === 'undefined') {
    return;
  }

  // ============================================
  // SECTION 3.5: CSS INJECTION
  // ============================================

  /**
   * Inject CSS styles for the filter
   */
  function injectCSS() {
    const style = document.createElement('style');
    style.textContent = EMPTY_QUEUE_CSS + UI_CSS;
    document.head.appendChild(style);
  }

  // Inject CSS immediately
  injectCSS();

  // Setup home button tracking and navigation interceptor early
  setupHomeButtonTracking();
  setupNavigationInterceptor();
  // Listen for quiz lifecycle events so the per-level statistics stay in sync
  setupQuizStatisticsTracking();
  // A page render is a new quiz session (or none). This runs before the Queue
  // Manipulator re-applies our filter for the new page: it handles the same
  // event, but asynchronously.
  document.addEventListener('turbo:before-render', (event) => {
    resetSessionTracking();
    state.turboNewBody = (event.detail && event.detail.newBody) || null;
  });
  document.addEventListener('turbo:render', releaseLeftoverTurboBody);

  // ============================================
  // SECTION 4: DATA LOADING FUNCTIONS
  // ============================================

  /**
   * Load every subject from WaniKani (via WKOF) and build the level and SRS
   * maps. Done once per page: levels never change, and the SRS stages are only
   * a fallback. This is also the only load - the Queue Manipulator is not asked
   * for its own copy (see setupQueueFilter).
   * @returns {Promise<boolean>} Whether the data loaded
   */
  function loadItemData() {
    if (state.itemDataPromise) {
      return state.itemDataPromise;
    }

    const config = {
      wk_items: {
        options: {
          assignments: true
        },
        filters: {} // Get all items
      }
    };

    wkof.include('ItemData');
    state.itemDataPromise = wkof.ready('ItemData')
      .then(() => wkof.ItemData.get_items(config))
      .then(items => {
        buildSubjectMaps(items);
        return true;
      })
      .catch(() => {
        state.itemDataPromise = null; // Try again on the next review page
        alert('Level Filter: Failed to load level data. The filter will not work this session.');
        return false;
      });
    return state.itemDataPromise;
  }

  /**
   * Build the subject_id -> level and subject_id -> srs_stage maps
   * @param {Array} items - Items from ItemData
   */
  function buildSubjectMaps(items) {
    items.forEach(item => {
      if (!item || !item.data || !Number.isFinite(item.data.level)) {
        return;
      }

      state.subjectLevelMap[item.id] = item.data.level;

      // Fallback SRS stage, for when the queue does not carry WaniKani's own
      if (item.assignments && Number.isFinite(item.assignments.srs_stage)) {
        state.subjectSrsMap[item.id] = item.assignments.srs_stage;
      }
    });
  }

  // ============================================
  // SECTION 5: UI FUNCTIONS
  // ============================================

  /**
   * Create a DOM element with common attributes
   * @param {string} tag - The element tag name
   * @param {Object} options - Element options
   * @returns {HTMLElement} The created element
   */
  function createElement(tag, options = {}) {
    const element = document.createElement(tag);

    if (options.id) {
      element.id = options.id;
    }
    if (options.text !== undefined) {
      element.textContent = options.text;
    }
    if (options.html !== undefined) {
      element.innerHTML = options.html;
    }
    if (options.cssText) {
      element.style.cssText = options.cssText;
    }
    if (options.attrs) {
      Object.entries(options.attrs).forEach(([key, value]) => {
        element.setAttribute(key, value);
      });
    }

    return element;
  }

  /**
   * Create the container for the dropdown UI. Its positioning is applied when
   * it is placed (see placeMenuIn).
   * @param {HTMLSelectElement} dropdown - The dropdown to insert
   * @returns {HTMLDivElement} The container element
   */
  function createDropdownContainer(dropdown) {
    const container = createElement('div', {
      id: UI_IDS.container
    });

    const label = createElement('label', {
      text: 'Level:',
      attrs: { for: UI_IDS.dropdown }
    });

    container.appendChild(label);
    container.appendChild(dropdown);

    // Add the SRS sort-direction toggle next to the dropdown, then the
    // back-to-back toggle
    container.appendChild(createSortToggle());
    container.appendChild(createBackToBackToggle());

    return container;
  }

  /**
   * Create the button that cycles the SRS sort mode
   * @returns {HTMLButtonElement} The toggle button element
   */
  function createSortToggle() {
    const button = createElement('button', {
      id: UI_IDS.sortToggle,
      attrs: { type: 'button' }
    });

    updateSortToggleLabel(button);

    button.addEventListener('click', () => {
      saveSortDirection(nextSortDirection(getSortDirection()));
      updateSortToggleLabel(button);

      // Remove empty queue message and class
      clearEmptyQueueUI();

      // Re-run the filter (and re-sort)
      refreshQueue();
    });

    return button;
  }

  /**
   * Create the button that switches back-to-back reviews on and off
   * @returns {HTMLButtonElement} The toggle button element
   */
  function createBackToBackToggle() {
    const button = createElement('button', {
      id: UI_IDS.backToBackToggle,
      text: 'B2B',
      attrs: { type: 'button', 'aria-label': 'Back-to-back reviews' }
    });

    updateBackToBackToggle(button);

    button.addEventListener('click', () => {
      saveBackToBack(!isBackToBackEnabled());
      updateBackToBackToggle(button);
      // No refresh needed: changing the setting re-applies the queue itself
      applyBackToBackSetting();
    });

    return button;
  }

  /**
   * Show the back-to-back toggle's state: pressed while it is on.
   * @param {HTMLButtonElement} button - The toggle button
   */
  function updateBackToBackToggle(button) {
    const enabled = isBackToBackEnabled();
    button.setAttribute('aria-pressed', String(enabled));
    button.title = enabled ? BACK_TO_BACK_TITLES.on : BACK_TO_BACK_TITLES.off;
  }

  /**
   * Ask the Queue Manipulator to rebuild the queue, which re-runs our filter.
   */
  function refreshQueue() {
    if (window.wkQueue && window.wkQueue.refresh) {
      window.wkQueue.refresh();
    }
  }

  /**
   * Update the toggle button's label/tooltip to reflect the current sort mode.
   * Tooltips describe what the next click will do.
   * @param {HTMLButtonElement} button - The toggle button
   */
  function updateSortToggleLabel(button) {
    const { text, title } = SORT_LABELS[getSortDirection()];
    button.textContent = text;
    button.title = title;
    button.setAttribute('aria-label', title);
  }

  /**
   * Remove empty-queue UI and styling
   */
  function clearEmptyQueueUI() {
    const message = document.getElementById(UI_IDS.noItemsMessage);
    if (message) {
      message.remove();
    }
    if (document.body) {
      document.body.classList.remove(EMPTY_QUEUE_CLASS);
    }
    // The quiz subtree is visible again, so the menu can go back to scrolling
    // with it.
    exitEmptyQueueLayout();
  }

  /**
   * Create the level filter dropdown element
   * @param {Object} counts - Object mapping level -> count
   * @returns {HTMLSelectElement} The dropdown element
   */
  function createLevelDropdown(counts) {
    const dropdown = document.createElement('select');
    dropdown.id = UI_IDS.dropdown;
    dropdown.setAttribute('aria-label', 'Filter by level');

    renderLevelOptions(dropdown, counts);

    // Save selection on change
    dropdown.addEventListener('change', (e) => {
      const selected = e.target.value;
      saveSelectedLevel(selected);
      // Remove empty queue message and class
      clearEmptyQueueUI();

      refreshQueue();
    });

    return dropdown;
  }

  /**
   * Fill the dropdown with "All Levels" plus one option per level that has
   * items, and select the saved level.
   *
   * The saved level is what the filter actually uses, so it is always shown -
   * as "Level N (0)" if nothing is left for it - rather than letting the
   * <select> silently fall back to "All Levels" while the queue is still
   * filtered. That fallback also left the "No Items Available" state stuck:
   * the message asks the user to pick "All Levels", but picking the option
   * that is already shown fires no change event.
   * @param {HTMLSelectElement} dropdown - The dropdown to fill
   * @param {Object} counts - Object mapping level -> count
   */
  function renderLevelOptions(dropdown, counts) {
    const levels = Object.keys(counts)
      .map(Number)
      .filter(level => counts[level] > 0);
    const selectedLevelNum = getSelectedLevelNumber();
    if (selectedLevelNum !== null && !levels.includes(selectedLevelNum)) {
      levels.push(selectedLevelNum);
    }
    levels.sort((a, b) => a - b);

    const totalCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
    const options = [createElement('option', { text: `All Levels (${totalCount})`, attrs: { value: 'all' } })];
    for (const level of levels) {
      options.push(createElement('option', {
        text: `Level ${level} (${counts[level] || 0})`,
        attrs: { value: String(level) }
      }));
    }

    dropdown.replaceChildren(...options);
    dropdown.value = selectedLevelNum === null ? 'all' : String(selectedLevelNum);
  }

  /**
   * Update the dropdown options based on current queue state
   * Called after filtering to reflect actual remaining items
   */
  function updateDropdownOptions() {
    if (state.dropdown) {
      renderLevelOptions(state.dropdown, selectableQueueLevelCounts());
    }
  }

  /**
   * Find the nearest scrollable ancestor of an element — the container whose
   * own scrolling actually moves the page content.
   *
   * On WaniKani's review page the window/document does NOT scroll; an inner
   * element does. That means an absolutely-positioned menu anchored to <body>
   * is positioned against the (viewport-sized) initial containing block and
   * appears to float, staying pinned on screen as you scroll. Anchoring it
   * inside the real scroll container instead lets it scroll away with the
   * content, since absolutely-positioned descendants of a scroll container
   * participate in that container's scrollable overflow.
   *
   * A candidate that merely *permits* scrolling is only used when no ancestor is
   * actually scrolling: WaniKani has non-scrolling `overflow-y: auto` wrappers,
   * and anchoring inside one clips the menu.
   *
   * This is only the opening guess. Which element scrolls depends on styling we
   * do not control and cannot reliably infer at insertion time (the content may
   * not have grown yet), so watchForScrollContainer corrects it from the first
   * real scroll event.
   *
   * @param {HTMLElement} start - Element to search upward from
   * @returns {HTMLElement|null} The scroll container, or null if none found
   */
  function findScrollContainer(start) {
    let node = start || null;
    let fallback = null;

    while (node && node !== document.body && node !== document.documentElement) {
      const overflowY = window.getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        if (node.scrollHeight > node.clientHeight) {
          return node; // Actually scrolling right now - this is the real one
        }
        if (!fallback) {
          fallback = node;
        }
      }
      node = node.parentElement;
    }

    return fallback;
  }

  /**
   * Put the menu inside a given element, making that element a positioning
   * context first so our absolutely-positioned menu resolves against it (and so
   * scrolls with its content) rather than against the viewport.
   * @param {HTMLElement} parent - The element to place the menu in
   * @param {HTMLDivElement} container - The menu container to place
   */
  function placeMenuIn(parent, container) {
    // Only one element is ever patched: undo the previous patch when the menu
    // moves elsewhere, or that element would keep position:relative for good.
    if (state.patchedScrollContainer !== parent) {
      restorePatchedScrollContainer();
    }
    if (parent !== document.body && window.getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
      // Remember the patch so it can be undone and WaniKani's DOM put back.
      state.patchedScrollContainer = parent;
    }
    container.style.cssText = STYLES.containerBase + STYLES.containerAbsolute;
    parent.appendChild(container);
  }

  /**
   * Undo the position:relative that placeMenuIn forced onto an element.
   */
  function restorePatchedScrollContainer() {
    if (state.patchedScrollContainer) {
      state.patchedScrollContainer.style.position = '';
      state.patchedScrollContainer = null;
    }
  }

  /**
   * Correct the menu's anchor using the first scroll event that actually
   * happens. Reading the DOM can only tell us which element *may* scroll;
   * a scroll event tells us which one *does*, whatever WaniKani's layout is
   * doing. The listener is capturing because scroll events on elements do not
   * bubble, and it stays attached so a later layout change (a Turbo render
   * swapping the quiz subtree) is picked up too. It is registered once for the
   * page's lifetime, so it reads the current menu from state rather than
   * holding on to the first one it was given: that one may since have been
   * replaced, or removed because the user left the review page.
   */
  function watchForScrollContainer() {
    if (state.scrollWatchAttached) {
      return;
    }
    state.scrollWatchAttached = true;

    document.addEventListener('scroll', (event) => {
      const container = state.menuContainer;
      // No menu (not on a review page), or it has not been placed yet, or the
      // empty-queue state has parked it on <body> on purpose.
      if (!container || state.menuInsertTimer !== null || state.emptyQueueLayout) {
        return;
      }
      const target = event.target;
      // The document/window scrolling means body-anchored positioning is
      // already correct - an absolute menu on <body> scrolls with the page.
      if (!target || target === document || target === document.documentElement ||
          target === document.body || target.nodeType !== 1) {
        return;
      }
      // Already anchored correctly
      if (target === container.parentElement) {
        return;
      }
      placeMenuIn(target, container);
    }, true);
  }

  /**
   * Anchor the menu so it scrolls away with the content instead of floating.
   * Starts from a best guess (see findScrollContainer) and then lets the first
   * scroll event correct it.
   * @param {HTMLDivElement} container - The menu container to place
   * @param {HTMLElement|null} anchor - A known in-content element to search from
   */
  function anchorMenuToScroll(container, anchor) {
    const scrollContainer = findScrollContainer(anchor) ||
                            findScrollContainer(document.querySelector('.quiz'));

    placeMenuIn(scrollContainer || document.body, container);
    watchForScrollContainer();
  }

  /**
   * Park the menu on <body>, pinned to the viewport, while the quiz subtree is
   * hidden. The real scroll container is inside that subtree, so leaving the
   * menu there would hide it at exactly the moment the "no items - pick another
   * level" message asks the user to use it. Nothing scrolls in this state, so
   * fixed positioning is right.
   */
  function enterEmptyQueueLayout() {
    const container = state.menuContainer;
    if (!container || state.emptyQueueLayout) {
      return;
    }
    state.emptyQueueLayout = true;
    state.menuParentBeforeEmptyQueue = container.parentElement;
    container.style.cssText = STYLES.containerBase + STYLES.containerFixed;
    document.body.appendChild(container);
  }

  /**
   * Put the menu back where it was before the empty-queue state parked it, so it
   * resumes scrolling with the content.
   */
  function exitEmptyQueueLayout() {
    if (!state.emptyQueueLayout) {
      return;
    }
    state.emptyQueueLayout = false;

    const container = state.menuContainer;
    const parent = state.menuParentBeforeEmptyQueue;
    state.menuParentBeforeEmptyQueue = null;
    if (!container) {
      return;
    }
    // The old parent may have been swapped out by Turbo while we were away.
    placeMenuIn(parent && parent.isConnected ? parent : document.body, container);
  }

  /**
   * Anchor the menu next to the page header if the header is there yet.
   * @param {HTMLDivElement} container - The menu container to place
   * @returns {boolean} True if the header was found and the menu placed
   */
  function tryAnchorMenuNearHeader(container) {
    // Look for the home button or header area
    const homeButton = document.querySelector('.wk-icon--home') ||
                      document.querySelector('[href="/"]');
    const header = homeButton ? homeButton.closest('header') : document.querySelector('header');
    if (!homeButton && !header) {
      return false;
    }
    // Anchor inside the page's scroll container (not the sticky header) so
    // the menu stays at its starting position and scrolls away with the
    // content instead of floating as you scroll down.
    anchorMenuToScroll(container, header || homeButton);
    return true;
  }

  /**
   * Stop waiting for the page header, if we were.
   */
  function stopMenuInsertTimer() {
    if (state.menuInsertTimer !== null) {
      clearInterval(state.menuInsertTimer);
      state.menuInsertTimer = null;
    }
  }

  /**
   * Insert the menu into the review page: right away if the header is already
   * there, otherwise once it appears (or, after HEADER_TIMEOUT, at the top-left
   * corner, still anchored to the scroll container where possible).
   * @param {HTMLDivElement} container - The menu container to insert
   */
  function insertMenuIntoPage(container) {
    stopMenuInsertTimer();
    if (tryAnchorMenuNearHeader(container)) {
      return;
    }

    let attempts = 0;
    const maxAttempts = HEADER_TIMEOUT / HEADER_CHECK_INTERVAL;
    state.menuInsertTimer = setInterval(() => {
      attempts++;
      if (tryAnchorMenuNearHeader(container)) {
        stopMenuInsertTimer();
      } else if (attempts >= maxAttempts) {
        stopMenuInsertTimer();
        anchorMenuToScroll(container, null);
      }
    }, HEADER_CHECK_INTERVAL);
  }

  /**
   * Setup the UI by creating and inserting the dropdown. Builds the menu only
   * once per review page: called again (on every queue manipulation), it just
   * puts the existing menu back if Turbo replaced the subtree that held it.
   */
  function setupUI() {
    if (state.menuContainer) {
      if (!state.menuContainer.isConnected && state.menuInsertTimer === null) {
        insertMenuIntoPage(state.menuContainer);
      }
      return;
    }

    // Built from the queue, so only once the filter has seen one with levels
    if (Object.keys(state.currentQueueLevelCounts).length === 0) {
      return;
    }

    state.dropdown = createLevelDropdown(selectableQueueLevelCounts());
    state.menuContainer = createDropdownContainer(state.dropdown);
    insertMenuIntoPage(state.menuContainer);
  }

  // ============================================
  // SECTION 6: FILTERING LOGIC
  // ============================================

  /**
   * Setup queue manipulation using wkQueue
   */
  function setupQueueFilter() {
    const wkQueue = window.wkQueue;
    if (!wkQueue || !wkQueue.addTotalChange || state.queueFilterOwner === wkQueue) {
      return;
    }

    // Register for reviews and extra study only. Without a page selector the
    // Queue Manipulator also runs total-change callbacks on lesson queues, so
    // once a review session had registered the filter, starting lessons
    // filtered the lesson batch by the review level and the auto-switch
    // overwrote the saved level.
    const registrar = typeof wkQueue.on === 'function'
      ? wkQueue.on('review', 'extraStudy')
      : wkQueue;
    // No openFramework option: levels come from our own item data (loaded once,
    // see loadItemData) and SRS stages from the queue itself. Asking for it
    // made the library load all item data a second time, and every read of a
    // queue item's `.item` then returns a deep copy of the whole subject.
    registrar.addTotalChange(filterQueueByLevel);

    state.queueFilterOwner = wkQueue;
  }

  /**
   * Filter the queue to only include items from the selected level
   * This function is called by wkQueue whenever the queue changes
   */
  function filterQueueByLevel(queue) {
    // The Queue Manipulator also treats recent-mistakes quizzes as extra study.
    // The menu is only offered on isReviewPage() pages, so leave others alone.
    if (!isReviewPage()) {
      return queue;
    }

    // Leave out what the user has already answered this session; the queue we
    // are handed still lists it (see SECTION 6.5).
    recordFinishedSubjects();
    const pending = queue.filter(queueItem => !state.finishedSubjects.has(queueItem.id));

    // Selection decides which items stay; sorting is applied once, uniformly.
    const result = sortQueueBySrs(selectQueueForLevel(pending));
    rememberHandoff(result);
    return result;
  }

  /**
   * Pick the set of queue items to review based on the selected level, updating
   * the tracking state and UI as a side effect. Returns the (unsorted) queue.
   * @param {Array} queue - The current review queue
   * @returns {Array} The queue items to review
   */
  function selectQueueForLevel(queue) {
    // Remove empty queue styling first
    clearEmptyQueueUI();

    const itemsByLevel = trackQueueLevels(queue);

    // Ensure the menu exists. It lives inside the quiz subtree, which Turbo can
    // replace wholesale and take the menu with it; setupUI puts it back.
    setupUI();

    const selection = pickItemsForSelectedLevel(queue, itemsByLevel);

    // Refresh the dropdown last, so it shows the level actually being filtered
    // (the pick above may have just auto-switched it).
    updateDropdownOptions();

    return selection;
  }

  /**
   * Group the queue by level, record the per-level counts, and remember every
   * subject we have ever seen so the statistics can work out each level's
   * session total (see SECTION 10.5).
   * @param {Array} queue - The current review queue
   * @returns {Map<number, Array>} Level -> that level's queue items, in queue order
   */
  function trackQueueLevels(queue) {
    const itemsByLevel = new Map();
    const idsStillQueued = new Set();
    for (const queueItem of queue) {
      const itemLevel = getQueueItemLevel(queueItem);
      if (itemLevel === null) {
        continue;
      }
      if (!itemsByLevel.has(itemLevel)) {
        itemsByLevel.set(itemLevel, []);
      }
      itemsByLevel.get(itemLevel).push(queueItem);
      const subjectId = recordSessionSubject(itemLevel, queueItem);
      if (subjectId !== null) {
        idsStillQueued.add(subjectId);
      }
    }
    reconcileCompletedSubjects(idsStillQueued);

    state.currentQueueLevelCounts = {};
    for (const [level, items] of itemsByLevel) {
      state.currentQueueLevelCounts[level] = items.length;
    }
    return itemsByLevel;
  }

  /**
   * Choose the queue items for the selected level, auto-switching to the
   * closest level with work left when the selected one has none, or showing
   * the empty-queue message when no level does.
   * @param {Array} queue - The current review queue
   * @param {Map<number, Array>} itemsByLevel - The queue grouped by level
   * @returns {Array} The queue items to review
   */
  function pickItemsForSelectedLevel(queue, itemsByLevel) {
    const selectedLevel = getSelectedLevelNumber();
    if (selectedLevel === null) {
      return queue; // "All Levels"
    }

    // Without a single recognisable level there is nothing to filter on (and no
    // menu to pick another level from), so do not hide the quiz behind the
    // "No Items Available" message - review everything instead.
    if (itemsByLevel.size === 0) {
      return queue;
    }

    const levelItems = itemsByLevel.get(selectedLevel);
    if (levelItems) {
      return levelItems;
    }

    // The queue holds nothing for this level, so it is done
    markLevelExhausted(selectedLevel);

    // A level the user has already finished still appears in the queue (see
    // state.exhaustedLevels), so it must be excluded or we would hand the user
    // straight back to a level they just cleared.
    const candidates = [...itemsByLevel.keys()].filter(level => !isLevelExhausted(level));
    const closestLevel = findClosestLevel(candidates, selectedLevel);

    if (closestLevel !== null) {
      const newLevelQueue = itemsByLevel.get(closestLevel);
      switchToLevel(selectedLevel, closestLevel, newLevelQueue.length);
      return newLevelQueue;
    }

    // No levels have items at all - show message. Move the menu out of the
    // quiz subtree first, since the class about to be added hides it.
    enterEmptyQueueLayout();
    document.body.classList.add(EMPTY_QUEUE_CLASS);
    showNoItemsMessage();
    return queue; // Return original queue to prevent redirect
  }

  /**
   * Find the level closest to a target, preferring the lower one on a tie
   * @param {Iterable<number>} levels - Candidate levels
   * @param {number} targetLevel - The level to find closest match for
   * @returns {number|null} Closest level, or null if there are no candidates
   */
  function findClosestLevel(levels, targetLevel) {
    let closestLevel = null;
    let minDistance = Infinity;

    for (const level of levels) {
      const distance = Math.abs(level - targetLevel);

      // If distance is smaller, or same distance but lower level (prefer lower)
      if (distance < minDistance || (distance === minDistance && level < closestLevel)) {
        minDistance = distance;
        closestLevel = level;
      }
    }

    return closestLevel;
  }

  /**
   * Make another level the selected one and tell the user. The caller decides
   * how the queue gets rebuilt for it.
   * @param {number} fromLevel - The level that ran out
   * @param {number} toLevel - The level to switch to
   * @param {number} itemCount - Number of items in the new level
   */
  function switchToLevel(fromLevel, toLevel, itemCount) {
    saveSelectedLevel(String(toLevel));
    // Only call the level complete if the user actually reviewed it this
    // session; otherwise it simply had nothing due (e.g. picked days ago).
    const reviewedThisSession = Boolean(state.sessionLevelSubjects[fromLevel] &&
                                        state.sessionLevelSubjects[fromLevel].size > 0);
    showLevelSwitchNotification(fromLevel, toLevel, itemCount, reviewedThisSession);
  }

  /**
   * Tell WaniKani whether to finish each subject - both its meaning and its
   * reading - before moving on to the next one ("back-to-back"). This is the
   * Queue Manipulator's completeSubjectsInOrder, WaniKani's own quiz setting
   * (and its behaviour in extra study), so the queue's order - including the
   * SRS sort - is then followed strictly.
   *
   * While the toggle is off the setting is left alone, so another script that
   * manages it is not overridden; it is only handed back (set to null) if we
   * had switched it on. Changing it makes the Queue Manipulator re-apply the
   * queue, and WaniKani then forgets a half-answered item: that item is asked
   * in full again.
   */
  function applyBackToBackSetting() {
    const wkQueue = window.wkQueue;
    if (!wkQueue || !('completeSubjectsInOrder' in wkQueue)) {
      return;
    }
    if (isBackToBackEnabled()) {
      wkQueue.completeSubjectsInOrder = true;
      state.backToBackApplied = true;
    } else {
      releaseBackToBackSetting();
    }
  }

  /**
   * Hand the back-to-back setting back if we switched it on. The Queue
   * Manipulator keeps it for the whole page, lesson quizzes included, so this
   * also runs when the user leaves reviews.
   */
  function releaseBackToBackSetting() {
    if (state.backToBackApplied && window.wkQueue) {
      window.wkQueue.completeSubjectsInOrder = null;
    }
    state.backToBackApplied = false;
  }

  // ============================================
  // SECTION 6.5: FINISHED SUBJECTS
  // ============================================
  //
  // The Queue Manipulator rebuilds the queue from the session's original list
  // on every refresh (a level change, a sort change, an auto-switch) and leaves
  // finished subjects out only if WaniKani's didCompleteSubject event told it
  // about them. WaniKani no longer fires that event, so without this every
  // refresh put already-answered subjects back in front of the user.
  //
  // WaniKani's live quiz queue (the quiz-queue Stimulus controller) still holds
  // exactly what is left: a subject stays in it until both of its questions
  // are answered correctly, then leaves. So a subject we handed over last time
  // that is no longer in the live queue has been finished. That is only
  // trusted while WaniKani's own completed counter has moved by at least as
  // many: if something else emptied the queue (wrap-up dropping items, another
  // script), the subjects are kept rather than silently lost.

  /**
   * Record the subjects finished since we last handed WaniKani a queue.
   */
  function recordFinishedSubjects() {
    const handed = state.handedToQuiz;
    if (!handed || state.completedAtHandoff === null) {
      return;
    }
    const live = readLiveQuizQueueIds();
    const completedNow = readNativeCompletedCount();
    if (live === null || completedNow === null) {
      return;
    }

    const gone = [...handed].filter(id => !live.has(id));
    if (gone.length > completedNow - state.completedAtHandoff) {
      return; // More left the queue than WaniKani counts as done - not trusted
    }
    for (const id of gone) {
      state.finishedSubjects.add(id);
    }
  }

  /**
   * Remember what we are about to hand WaniKani, to compare against later.
   * @param {Array} queue - The queue returned to the Queue Manipulator
   */
  function rememberHandoff(queue) {
    state.handedToQuiz = new Set(queue.map(queueItem => queueItem.id));
    state.completedAtHandoff = readNativeCompletedCount();
  }

  /**
   * Read the subject ids still waiting in WaniKani's live quiz queue.
   * @returns {Set<number>|null} The ids, or null if the queue is not readable
   */
  function readLiveQuizQueueIds() {
    try {
      const controller = getStimulusController('quiz-queue');
      const quizQueue = controller && controller.quizQueue;
      if (!quizQueue || !Array.isArray(quizQueue.activeQueue) ||
          !Array.isArray(quizQueue.backlogQueue) || !Array.isArray(quizQueue.remainingIds)) {
        return null;
      }
      return new Set([
        ...quizQueue.activeQueue.map(subject => subject.id),
        ...quizQueue.backlogQueue.map(subject => subject.id),
        ...quizQueue.remainingIds
      ]);
    } catch (error) {
      return null; // Internals changed - fall back to trusting the queue
    }
  }

  // ============================================
  // SECTION 7: STORAGE FUNCTIONS
  // ============================================

  /**
   * Normalize a stored level value to 'all' or a numeric string
   * @param {string|number|null|undefined} value - Stored or incoming value
   * @returns {string} Normalized level value
   */
  function normalizeSelectedLevel(value) {
    if (value === null || value === undefined || value === 'all') {
      return 'all';
    }

    const stringValue = String(value).trim();
    if (!/^\d+$/.test(stringValue)) {
      return 'all';
    }

    const parsed = Number.parseInt(stringValue, 10);
    return parsed > 0 ? String(parsed) : 'all';
  }

  /**
   * Get the currently selected level from localStorage
   * @returns {string} The selected level or 'all'
   */
  function getSelectedLevel() {
    const storedValue = localStorage.getItem(STORAGE_KEY);
    const normalized = normalizeSelectedLevel(storedValue);

    if (normalized === 'all' && storedValue !== null) {
      localStorage.removeItem(STORAGE_KEY);
    }

    return normalized;
  }

  /**
   * Get the selected level as a number, or null when "All Levels" is selected.
   * getSelectedLevel() (via normalizeSelectedLevel) always yields 'all' or a
   * positive-integer string, so the parse here never produces NaN.
   * @returns {number|null} The selected level number, or null for "all"
   */
  function getSelectedLevelNumber() {
    const selectedLevel = getSelectedLevel();
    return selectedLevel === 'all' ? null : Number.parseInt(selectedLevel, 10);
  }

  /**
   * Save the selected level to localStorage
   * @param {string|number} level - The level to save
   */
  function saveSelectedLevel(level) {
    const normalized = normalizeSelectedLevel(level);
    if (normalized === 'all') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, normalized);
    }
  }

  /**
   * Whether a sort mode is a valid, non-default value worth persisting.
   * Descending is the default and is never stored.
   * @param {string} direction - The sort mode to test
   * @returns {boolean} True if the mode should be persisted
   */
  function isPersistedSortDirection(direction) {
    return SORT_CYCLE.includes(direction) && direction !== SORT_DESC;
  }

  /**
   * Get the current SRS sort mode from localStorage
   * @returns {string} SORT_DESC (default), SORT_ASC, or SORT_NONE
   */
  function getSortDirection() {
    const stored = localStorage.getItem(SORT_STORAGE_KEY);
    return isPersistedSortDirection(stored) ? stored : SORT_DESC;
  }

  /**
   * Save the SRS sort mode to localStorage
   * @param {string} direction - SORT_DESC, SORT_ASC, or SORT_NONE
   */
  function saveSortDirection(direction) {
    if (isPersistedSortDirection(direction)) {
      localStorage.setItem(SORT_STORAGE_KEY, direction);
    } else {
      // Descending is the default, so no need to persist it
      localStorage.removeItem(SORT_STORAGE_KEY);
    }
  }

  /**
   * Whether back-to-back reviews are switched on (off by default)
   * @returns {boolean} True if each item should be finished before the next
   */
  function isBackToBackEnabled() {
    return localStorage.getItem(BACK_TO_BACK_STORAGE_KEY) === 'on';
  }

  /**
   * Save the back-to-back choice to localStorage
   * @param {boolean} enabled - Whether back-to-back reviews are on
   */
  function saveBackToBack(enabled) {
    if (enabled) {
      localStorage.setItem(BACK_TO_BACK_STORAGE_KEY, 'on');
    } else {
      // Off is the default, so no need to persist it
      localStorage.removeItem(BACK_TO_BACK_STORAGE_KEY);
    }
  }

  /**
   * Get the next sort mode in the cycle (desc -> asc -> none -> desc)
   * @param {string} direction - The current sort mode
   * @returns {string} The next sort mode
   */
  function nextSortDirection(direction) {
    const index = SORT_CYCLE.indexOf(direction);
    return SORT_CYCLE[(index + 1) % SORT_CYCLE.length];
  }

  // ============================================
  // SECTION 8: EMPTY QUEUE UI
  // ============================================

  /**
   * Show a message when there are no items from the selected level
   */
  function showNoItemsMessage() {
    // Remove existing message if any
    const existing = document.getElementById(UI_IDS.noItemsMessage);
    if (existing) {
      return; // Message already showing
    }

    const selectedLevel = getSelectedLevel();
    const message = createElement('div', {
      id: UI_IDS.noItemsMessage,
      cssText: STYLES.noItemsMessage,
      html: `
      <h2 style="margin-top: 0; color: #333;">No Items Available</h2>
      <p style="font-size: 16px; color: #666;">
        There are no review items available for <strong>Level ${selectedLevel}</strong> in the current session.
      </p>
      <p style="font-size: 14px; color: #888;">
        Try selecting a different level from the dropdown above, or select "All Levels" to review everything.
      </p>
    `
    });

    document.body.appendChild(message);
  }

  /**
   * Show a brief notification when auto-switching levels
   * @param {number} fromLevel - The level we're switching from
   * @param {number} toLevel - The level we're switching to
   * @param {number} itemCount - Number of items in the new level
   * @param {boolean} levelCompleted - Whether the user finished fromLevel this
   *   session, rather than it simply having nothing due
   */
  function showLevelSwitchNotification(fromLevel, toLevel, itemCount, levelCompleted) {
    const notification = createElement('div', {
      cssText: STYLES.notification,
      attrs: { class: NOTIFICATION_CLASS }
    });

    const reason = levelCompleted
      ? `Level ${fromLevel} complete!`
      : `No Level ${fromLevel} reviews right now.`;
    const items = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
    notification.textContent = `${reason} Switched to Level ${toLevel} (${items})`;

    document.body.appendChild(notification);

    // Auto-remove after 3 seconds. The exit is quicker and shallower than the
    // entrance - it only has to get out of the way, not announce itself - and
    // eases out like the entrance rather than easing in and out.
    setTimeout(() => {
      notification.style.animation = 'wkLevelFilterSlideUp 0.18s cubic-bezier(0.2, 0, 0, 1) forwards';
      setTimeout(() => notification.remove(), 180);
    }, 3000);
  }

  // ============================================
  // SECTION 9: NAVIGATION INTERCEPTOR
  // ============================================

  /**
   * Track clicks on the home button to distinguish user navigation from automatic redirects
   */
  function setupHomeButtonTracking() {
    document.addEventListener('click', (e) => {
      // Check if user clicked on home link or home icon
      const homeLink = e.target.closest('a[href="/"], a[href="/dashboard"], .wk-icon--home');
      if (homeLink) {
        state.userClickedHome = true;
        // Reset after a short delay in case navigation doesn't happen
        setTimeout(() => { state.userClickedHome = false; }, 1000);
      }
    }, true); // Capture phase to catch before navigation
  }

  /**
   * Whether a URL points at the dashboard (WaniKani's home page). Compared by
   * path, so other pages whose URL merely ends in "/" are not mistaken for it.
   * @param {string|URL} url - The URL being visited
   * @returns {boolean} True for "/" and "/dashboard"
   */
  function isHomeUrl(url) {
    let path;
    try {
      path = new URL(url, window.location.href).pathname;
    } catch (error) {
      return false;
    }
    return path === '/' || /^\/dashboard(\/|$)/.test(path);
  }

  /**
   * Setup interceptor to prevent redirect when switching levels
   * This catches the redirect that wkQueue/WaniKani triggers when queue is empty
   */
  function setupNavigationInterceptor() {
    document.addEventListener('turbo:before-visit', (event) => {
      // Only intercept if we're on a review page
      if (!isReviewPage()) return;

      // Check if navigating to dashboard/home
      if (!isHomeUrl(event.detail.url)) return;

      // If user clicked home button, allow navigation
      if (state.userClickedHome) {
        state.userClickedHome = false;
        return;
      }

      // Check if we have a level filter active
      const selectedLevelNum = getSelectedLevelNumber();
      if (selectedLevelNum === null) return;

      // WaniKani is trying to end the session, which means the selected level
      // has genuinely run out - the most reliable "level finished" signal we
      // get, since the queue itself keeps listing answered subjects.
      markLevelExhausted(selectedLevelNum);

      // Find the closest other level that still has work left
      const otherLevels = Object.keys(state.currentQueueLevelCounts)
        .map(Number)
        .filter(level => !isLevelExhausted(level));
      const closestLevel = findClosestLevel(otherLevels, selectedLevelNum);

      if (closestLevel === null) return; // Nothing left anywhere, allow redirect

      // Prevent the redirect and switch to the new level
      event.preventDefault();
      switchToLevel(selectedLevelNum, closestLevel, state.currentQueueLevelCounts[closestLevel] || 0);
      updateDropdownOptions();

      // Refresh the queue to load the new level's items
      refreshQueue();
    }, true); // Use capture phase to intercept before other handlers
  }

  // ============================================
  // SECTION 10: UTILITY FUNCTIONS
  // ============================================

  /**
   * Record that a level has no work left this session, so it stops being
   * offered in the dropdown and stops being a candidate to auto-switch to.
   * @param {number} level - The finished level
   */
  function markLevelExhausted(level) {
    if (Number.isFinite(level)) {
      state.exhaustedLevels.add(level);
    }
  }

  /**
   * Whether a level has already been finished this session.
   * @param {number} level - The level to test
   * @returns {boolean} True if the level is done
   */
  function isLevelExhausted(level) {
    return state.exhaustedLevels.has(level);
  }

  /**
   * The current queue's per-level counts with finished levels removed - i.e.
   * the levels the user can still usefully pick.
   * @returns {Object} Object mapping level -> count
   */
  function selectableQueueLevelCounts() {
    const counts = {};
    for (const key of Object.keys(state.currentQueueLevelCounts)) {
      const level = Number(key);
      if (!isLevelExhausted(level)) {
        counts[level] = state.currentQueueLevelCounts[key];
      }
    }
    return counts;
  }

  /**
   * Get the level for a queue item from the item data
   * @param {Object} queueItem - Queue item from wkQueue
   * @returns {number|null} Level number, or null if unavailable
   */
  function getQueueItemLevel(queueItem) {
    const level = queueItem ? state.subjectLevelMap[queueItem.id] : undefined;
    return Number.isFinite(level) ? level : null;
  }

  /**
   * Get the SRS stage for a queue item. Prefers the stage WaniKani put on the
   * review page itself (the Queue Manipulator exposes it as `srs`), which is
   * as fresh as the session; the item data, cached by WKOF and loaded once
   * per page, is only the fallback.
   * @param {Object} queueItem - Queue item from wkQueue
   * @returns {number|null} SRS stage, or null if unavailable
   */
  function getQueueItemSrs(queueItem) {
    if (!queueItem) {
      return null;
    }
    if (Number.isFinite(queueItem.srs)) {
      return queueItem.srs;
    }
    const fallback = state.subjectSrsMap[queueItem.id];
    return Number.isFinite(fallback) ? fallback : null;
  }

  /**
   * Sort a queue by SRS stage according to the current sort mode. When sorting
   * is off (SORT_NONE) the queue is returned unchanged to preserve its original
   * (random) order. Otherwise returns a new array with items lacking a known
   * SRS stage placed last.
   * @param {Array} queue - The queue to sort
   * @returns {Array} The queue, sorted or untouched depending on the mode
   */
  function sortQueueBySrs(queue) {
    const direction = getSortDirection();
    if (direction === SORT_NONE) {
      return queue;
    }

    const factor = direction === SORT_ASC ? 1 : -1;

    // Look each stage up once rather than on every comparison
    return queue
      .map(queueItem => ({ queueItem, srs: getQueueItemSrs(queueItem) }))
      .sort((a, b) => {
        if (a.srs === null && b.srs === null) return 0;
        if (a.srs === null) return 1;
        if (b.srs === null) return -1;

        return (a.srs - b.srs) * factor;
      })
      .map(entry => entry.queueItem);
  }

  /**
   * Check if the current page is a review or extra study session - the pages
   * the Queue Manipulator calls "review" and "extraStudy" (bar recent-mistakes
   * quizzes, which this script does not offer the menu on).
   * @returns {boolean} True if on review page
   */
  function isReviewPage() {
    return /^\/subjects\/(review|extra_study)(\/|$)/.test(window.location.pathname);
  }

  // ============================================
  // SECTION 10.5: QUIZ STATISTICS SYNC
  // ============================================
  //
  // WaniKani's review header is driven by two Stimulus controllers:
  //   - `quiz-statistics` exposes the "completed" and "to go" counts via the
  //     `completeCount` / `remainingCount` targets (plus `percentCorrect`).
  //   - `quiz-progress` draws the progress bar via updateProgress({ detail:
  //     { percentComplete } }).
  // When the queue is filtered, the Queue Manipulator rewrites the queue and
  // the `remainingCount` target, and it resets the quiz's internal item total to
  // the *filtered* length. Once we auto-switch levels the native code derives
  // "to go" and the progress bar from mismatched numbers, so both drift. We
  // therefore own those two while a specific level is selected, and leave
  // `completeCount` to WaniKani -- its value is already the session-wide total
  // we want.
  //
  // A level's session total comes from the queue: every subject id we have ever
  // seen at that level. How many of them are done comes from two signals:
  //   - The queue reconciles: on every manipulation, any previously seen id that
  //     is no longer in the queue must be finished (finished subjects are left
  //     out of it, see SECTION 6.5). Authoritative and self-correcting, but
  //     manipulations are infrequent (a refresh, a level switch) -- not one per
  //     answered item.
  //   - WaniKani's own "completed" counter, which we never write and which does
  //     keep moving. Its increase since the last reconciliation is how many
  //     subjects of the selected level are newly done, because a filtered queue
  //     holds only that level's items.
  // WaniKani's didCompleteSubject event used to tick the count between
  // manipulations, but it is no longer fired. `completeCount` itself is never
  // written: WaniKani's own value is already the session-wide total we want.

  /**
   * Resolve a Stimulus controller instance by identifier, or null if Stimulus
   * or the controller's element is not present.
   * @param {string} name - The controller identifier (e.g. 'quiz-statistics')
   * @returns {Object|null} The controller instance, or null
   */
  function getStimulusController(name) {
    const stimulus = window.Stimulus;
    if (!stimulus || typeof stimulus.getControllerForElementAndIdentifier !== 'function') {
      return null;
    }
    const element = document.querySelector(`[data-controller~="${name}"]`);
    if (!element) {
      return null;
    }
    return stimulus.getControllerForElementAndIdentifier(element, name);
  }

  /**
   * Remember that a subject belongs to this session, keyed by its level. The
   * accumulated Set for a level is that level's session total: every subject we
   * have seen in the queue, whether or not it is still there. Items answered
   * incorrectly go back into the queue, and re-adding an id to a Set is a no-op,
   * so a subject is counted exactly once however many times it comes around.
   * @param {number} level - The subject's level
   * @param {Object} queueItem - Queue item from wkQueue
   * @returns {number|null} The recorded subject id, or null if unusable
   */
  function recordSessionSubject(level, queueItem) {
    const id = queueItem && queueItem.id;
    if (!Number.isFinite(id)) {
      return null;
    }
    if (!state.sessionLevelSubjects[level]) {
      state.sessionLevelSubjects[level] = new Set();
    }
    state.sessionLevelSubjects[level].add(id);
    return id;
  }

  /**
   * Reconcile each level's completed count against a freshly handed queue: a
   * subject we have seen this session but that is no longer queued is finished,
   * and one that is queued is not.
   *
   * The count is recomputed rather than added to, so the queue always has the
   * last word. An item answered incorrectly can leave the queue and come back;
   * if a manipulation caught it mid-flight, an add-only count would treat it as
   * finished forever and under-report "to go" for the rest of the session.
   * Recomputing also absorbs items dropped rather than answered (e.g. during
   * wrap-up), so "to go" can still reach 0. Between manipulations - which are
   * infrequent - WaniKani's own completed counter is measured from the
   * baseline taken here (see completedSinceReconcile).
   * @param {Set} idsStillQueued - Subject ids present in the current queue
   */
  function reconcileCompletedSubjects(idsStillQueued) {
    for (const key of Object.keys(state.sessionLevelSubjects)) {
      let completed = 0;
      for (const id of state.sessionLevelSubjects[key]) {
        if (!idsStillQueued.has(id)) {
          completed++;
        }
      }
      state.reconciledBaseByLevel[key] = completed;
    }
    // Baseline for the native-counter signal: from here until the next
    // reconciliation, every subject WaniKani counts as finished is one more
    // subject of the selected level done (a filtered queue holds only that
    // level's items).
    state.nativeCompletedAtReconcile = readNativeCompletedCount();
  }

  /**
   * Read WaniKani's own "completed" counter. We never write this element, so it
   * is an independent, always-moving signal - unlike the quiz lifecycle events,
   * which WaniKani has renamed or dropped, and unlike queue manipulations,
   * which are infrequent.
   * @returns {number|null} The count, or null if unavailable/unparseable
   */
  function readNativeCompletedCount() {
    const target = document.querySelector('[data-quiz-statistics-target="completeCount"]');
    if (!target) {
      return null;
    }
    const value = Number.parseInt(target.textContent, 10);
    return Number.isFinite(value) ? value : null;
  }

  /**
   * How many subjects have been finished since the last queue reconciliation,
   * according to WaniKani's own counter. Zero when the counter is unreadable or
   * has gone backwards (it resets between sessions).
   * @returns {number} Subjects completed since the last reconciliation
   */
  function completedSinceReconcile() {
    const now = readNativeCompletedCount();
    if (now === null || state.nativeCompletedAtReconcile === null) {
      return 0;
    }
    return Math.max(0, now - state.nativeCompletedAtReconcile);
  }

  /**
   * Update the progress bar to a given completion percentage, if the
   * quiz-progress controller is available.
   * @param {number} percentComplete - Completion percentage (0-100)
   */
  function updateQuizProgressBar(percentComplete) {
    try {
      const controller = getStimulusController('quiz-progress');
      if (controller && typeof controller.updateProgress === 'function') {
        controller.updateProgress({ detail: { percentComplete } });
      }
    } catch (error) {
      // Ignore - the progress bar is non-essential and its internals may change
    }
  }

  /**
   * Re-assert the quiz statistics while a specific level is filtered: the "to
   * go" count and the progress bar are rewritten to describe just the selected
   * level. The "completed" counter is deliberately left alone -- WaniKani's own
   * value is already the session-wide total we want, and owning it meant a stuck
   * "0" whenever our completion tracking missed. No-op when no specific level is
   * selected (the native counts are already right for "All Levels"), when we
   * have not seen this level in the queue yet, or when the elements are absent.
   */
  function syncQuizStatistics() {
    const levelNum = getSelectedLevelNumber();
    if (levelNum === null) {
      return;
    }

    const sessionSubjects = state.sessionLevelSubjects[levelNum];
    if (!sessionSubjects || sessionSubjects.size === 0) {
      return; // Haven't observed this level in the queue yet
    }

    const remainingTarget = document.querySelector('[data-quiz-statistics-target="remainingCount"]');
    if (!remainingTarget) {
      return;
    }

    // The level's session total minus what we know is finished: the count as
    // of the last queue reconciliation, plus what WaniKani has marked done
    // since then.
    const total = sessionSubjects.size;
    const levelComplete = Math.min(total,
      (state.reconciledBaseByLevel[levelNum] || 0) + completedSinceReconcile());
    const remaining = total - levelComplete;

    remainingTarget.textContent = String(remaining);

    const percentComplete = Math.round((100 * levelComplete) / total);
    updateQuizProgressBar(percentComplete);
  }

  /**
   * Defer a statistics sync to the next tick so it runs after WaniKani's own
   * (native) handlers have updated the counts for the same event.
   */
  function scheduleQuizStatisticsSync() {
    setTimeout(syncQuizStatistics, 0);
  }

  /**
   * Register the quiz lifecycle listeners that re-assert the per-level
   * statistics after WaniKani recomputes them. The events only trigger a sync;
   * the counts themselves come from the queue and WaniKani's completed
   * counter, so an event WaniKani renames or stops firing costs freshness
   * rather than the counts. Syncing more often than needed is harmless
   * because it rewrites the same value.
   */
  function setupQuizStatisticsTracking() {
    if (state.statsListenersRegistered) {
      return;
    }
    state.statsListenersRegistered = true;

    // A new question is shown (including right after a queue manipulation or
    // level switch), or a question was just answered: re-assert the counts the
    // native code may have recomputed.
    const syncEvents = [
      'willShowNextQuestion',
      'didAnswerQuestion'
    ];
    for (const eventName of syncEvents) {
      window.addEventListener(eventName, scheduleQuizStatisticsSync);
    }
  }

  /**
   * Work around WaniKani's in-place page updates breaking the Queue
   * Manipulator.
   *
   * WaniKani renders Turbo visits by morphing the current page into the new
   * one rather than swapping in the new <body>: the new page's unmatched parts
   * are moved into the live page and its matched parts stay behind, so the new
   * <body> ends up outside the document and half emptied. Queue Manipulator
   * 1.19 remembers that body from turbo:before-render and keeps working
   * against it, falling back to the live page only once it has no children
   * left. Every queue change after the visit then crashed looking for the
   * quiz queue in it, before our filter ever ran: on a session reached from
   * the dashboard there was no filtering and no menu until a full reload.
   *
   * Emptying the leftover body once Turbo has finished with it makes the
   * library fall back to the live page. A body that Turbo did swap in is in
   * the document and is left alone.
   */
  function releaseLeftoverTurboBody() {
    const newBody = state.turboNewBody;
    state.turboNewBody = null;
    if (newBody && !newBody.isConnected) {
      newBody.replaceChildren();
    }
  }

  // ============================================
  // SECTION 11: INITIALIZATION
  // ============================================

  /**
   * Initialize the level filter system
   */
  function initializeLevelFilter() {
    // Only run on review pages
    if (!isReviewPage()) {
      return;
    }

    // Prevent double initialization
    if (state.initialized) {
      return;
    }

    state.initialized = true;

    // Independent of the item data, so straight away
    applyBackToBackSetting();

    loadItemData()
      .then((loaded) => {
        if (!loaded) {
          // Without levels there is nothing to filter on; stay out of the way
          state.initialized = false; // Allow retry on the next review page
          return;
        }

        // Setup queue filter using wkQueue. Registering makes the Queue
        // Manipulator apply it, which builds the menu from the queue.
        setupQueueFilter();

        // On a Turbo-navigated session the filter already ran during
        // turbo:before-render, against the outgoing page; put that menu back.
        setupUI();
      })
      .catch(() => {
        state.initialized = false; // Allow retry on error
      });
  }

  /**
   * Handle turbo navigation events
   */
  function handleTurboLoad() {
    // Remove UI if not on review page
    if (!isReviewPage()) {
      cleanupUI();
      state.initialized = false; // Allow re-initialization if we return to review page
      return;
    }

    captureMissingBaselines();

    // Use setTimeout to ensure DOM is ready
    setTimeout(() => {
      initializeLevelFilter();
    }, 0);
  }

  /**
   * Take the WaniKani completed-counter baselines that could not be read when
   * the filter last ran. On a Turbo-navigated session the Queue Manipulator
   * runs it during turbo:before-render, while the outgoing page (with no quiz
   * statistics) is still in the document. Without a baseline "to go" would
   * stay at the level's total and finished subjects would never be confirmed.
   * By turbo:load the new page is in, and nothing has been answered yet.
   */
  function captureMissingBaselines() {
    const completed = readNativeCompletedCount();
    if (completed === null) {
      return;
    }
    if (state.handedToQuiz && state.completedAtHandoff === null) {
      state.completedAtHandoff = completed;
    }
    if (state.nativeCompletedAtReconcile === null &&
        Object.keys(state.sessionLevelSubjects).length > 0) {
      state.nativeCompletedAtReconcile = completed;
    }
  }

  /**
   * Clean up the filter UI when leaving review page
   */
  function cleanupUI() {
    // Stop waiting for the header, so a pending insert cannot put the menu on
    // whatever page we are on now
    stopMenuInsertTimer();

    // Remove the dropdown container and drop the references, so the next
    // review page builds a fresh menu. Done before clearEmptyQueueUI so leaving
    // the empty-queue layout has no menu to put back.
    const container = state.menuContainer;
    state.menuContainer = null;
    state.dropdown = null;
    if (container) {
      container.remove();
    }

    // Remove empty queue styling
    clearEmptyQueueUI();

    // Undo the position:relative we forced onto WaniKani's scroll container
    restorePatchedScrollContainer();

    // Keep back-to-back to reviews: lesson quizzes would inherit it otherwise
    releaseBackToBackSetting();

    resetSessionTracking();
  }

  /**
   * Drop the session's queue and statistics tracking so it can't leak into the
   * next review session (the window listeners outlive a single session).
   */
  function resetSessionTracking() {
    state.finishedSubjects = new Set();
    state.handedToQuiz = null;
    state.completedAtHandoff = null;
    state.currentQueueLevelCounts = {};
    state.sessionLevelSubjects = {};
    state.reconciledBaseByLevel = {};
    state.nativeCompletedAtReconcile = null;
    state.exhaustedLevels = new Set();
  }

  // ============================================
  // SECTION 12: STARTUP
  // ============================================

  // Initial load
  if (isReviewPage()) {
    initializeLevelFilter();
  }

  // Handle turbo page transitions. turbo:load follows every visit; also
  // listening to turbo:render ran this twice per visit (and on previews).
  document.addEventListener('turbo:load', handleTurboLoad);

})();
