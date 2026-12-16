// Sudoku: fastbandsolver.wasm solves and generates; fastbandtrace.wasm records a solve step by step for the replay.
// Both are built from the C++ by `make wasm` in the solver's repository. Rows, columns, bands and bits are numbered
// from 0, as in the code: r0c0 is the top-left cell, and a value v is stored as digit v - 1.
(async () => {
  // Puzzles from the solver's test set (puzzles.hpp).
  const EXAMPLES = [
    { name: 'inkala 2012', note: 'Arto Inkala’s “world’s hardest sudoku”',
      grid: '8..........36......7..9.2...5...7.......457.....1...3...1....68..85...1..9....4..' },
    { name: 'anti-backtrack', note: 'built to defeat solvers that fill cells in order',
      grid: '..............3.85..1.2.......5.7.....4...1...9.......5......73..2.1........4...9' },
    { name: '17 clues', note: 'one of the 49,158 known puzzles with 17 clues, the fewest a sudoku with one solution can have',
      grid: '........8..3...4...9..2..6.....79.......612...6.5.2.7...8...5...1.....2.4.5.....3' },
  ];

  const $ = id => document.getElementById(id);
  const gridEl = $('grid'), caption = $('caption'), panel = $('panel'), board = $('board');
  const buttons = {};
  for (const k of ['generate', 'solve', 'watch', 'clear']) buttons[k] = $(k);
  const introHTML = panel.innerHTML;

  const row = i => Math.floor(i / 9), col = i => i % 9, box = i => Math.floor(row(i) / 3) * 3 + Math.floor(col(i) / 3);
  const peers = (i, j) => i !== j && (row(i) === row(j) || col(i) === col(j) || box(i) === box(j));
  const cellName = c => `r${row(c)}c${col(c)}`;
  const popcount = x => { let n = 0; for (x >>>= 0; x; x &= x - 1) n++; return n; };
  const bitsOf = x => { const out = []; for (let b = 0; b < 32; b++) if (x >>> b & 1) out.push(b); return out; };
  // a value as a C++ binary literal, every bit drawn, a ' between groups of three
  const binary = (x, width) => '0b' + (x >>> 0).toString(2).padStart(width, '0').match(/.{3}/g).join("'");
  const list = items => items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1);
  const cap = text => text.charAt(0).toUpperCase() + text.slice(1);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;

  // ---------------------------------------------------------------------------
  // The grid: 81 inputs, row by row, and the replay's overlay above them
  // ---------------------------------------------------------------------------
  const cells = [], overlayCells = [];
  const overlay = $('overlay');
  for (let i = 0; i < 81; i++) {
    const c = document.createElement('input');
    c.inputMode = 'numeric'; c.autocomplete = 'off'; c.maxLength = 1;
    c.setAttribute('aria-label', `row ${row(i)}, column ${col(i)}`);
    c.addEventListener('keydown', e => onKey(e, i));
    c.addEventListener('input', () => setCell(i, c.value));
    c.addEventListener('focus', () => highlightPeers(i));
    c.addEventListener('blur', () => highlightPeers(-1));
    gridEl.insertBefore(c, overlay);
    cells.push(c);
    const o = document.createElement('div');
    o.className = 'oc';
    o.innerHTML = '<div class="pm">' + '<span></span>'.repeat(9) + '</div><div class="big"></div>';
    overlay.appendChild(o);
    overlayCells.push({ el: o, big: o.querySelector('.big'), pm: [...o.querySelectorAll('.pm span')], score: null });
  }
  // r0-r8 down the left, c0-c8 along the top
  const rowLabels = [], colLabels = [];
  for (let k = 0; k < 9; k++) {
    const r = document.createElement('div'), c = document.createElement('div');
    r.className = c.className = 'lab';
    r.textContent = 'r' + k; c.textContent = 'c' + k;
    board.appendChild(r); board.appendChild(c);
    rowLabels.push(r); colLabels.push(c);
  }
  function placeLabels() {
    const size = cells[0].getBoundingClientRect().width;
    rowLabels.forEach((r, k) => Object.assign(r.style, { left: '0', width: '18px', top: `${20 + size * (k + .5) - 7}px` }));
    colLabels.forEach((c, k) => Object.assign(c.style, { top: '0', left: `${24 + size * k}px`, width: `${size}px` }));
  }
  placeLabels();
  window.addEventListener('resize', () => { placeLabels(); if (R) drawTimeline(); if (typeof fitPanel === 'function') fitPanel(); });

  function onKey(e, i) {
    if (watching) return;
    const move = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (move) {
      e.preventDefault();
      const j = i + move;
      if (j >= 0 && j < 81 && (move === 9 || move === -9 || row(j) === row(i))) cells[j].focus();
    } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0' || e.key === '.') {
      e.preventDefault(); setCell(i, '');
    } else if (/^[1-9]$/.test(e.key)) {
      e.preventDefault(); setCell(i, e.key);
    }
  }

  // Typing makes the cell a clue; any solved digits are no longer a solution of the new clues.
  function setCell(i, v) {
    if (watching) { cells[i].value = ''; return; }
    v = /^[1-9]$/.test(v) ? v : '';
    clearSolved();
    cells[i].value = v;
    markClashes();
    describeClues();
  }

  function highlightPeers(i) { cells.forEach((c, j) => c.classList.toggle('peer', !watching && i >= 0 && peers(i, j))); }
  function clearSolved() {
    cells.forEach(c => { if (c.classList.contains('solved')) { c.value = ''; c.classList.remove('solved'); } });
  }
  function markClashes() {
    const g = clues();
    let any = false;
    cells.forEach((c, i) => {
      const bad = g[i] > 0 && g.some((v, j) => v === g[i] && peers(i, j));
      c.classList.toggle('clash', bad); any ||= bad;
    });
    return any;
  }
  const clues = () => cells.map(c => c.classList.contains('solved') ? 0 : +c.value || 0);

  function show(grid, solved = null) {
    cells.forEach((c, i) => {
      c.classList.remove('solved', 'clash');
      c.value = grid[i] ? grid[i] : '';
      if (solved && !grid[i]) {
        c.value = solved[i];
        c.classList.add('solved');
        c.style.animationDelay = `${(row(i) + col(i)) * 22}ms`;  // a diagonal sweep
      }
    });
  }

  // ---------------------------------------------------------------------------
  // The solver: input and output are 81-int buffers in its memory, row by row, 0 for empty
  // ---------------------------------------------------------------------------
  let w;
  try {
    const bytes = await (await fetch('fastbandsolver.wasm')).arrayBuffer();
    w = (await WebAssembly.instantiate(bytes)).instance.exports;
  } catch (err) {
    setCaption('The solver could not be loaded in this browser.', true);
    Object.values(buttons).forEach(b => b.disabled = true);
    return;
  }
  const mem = () => new Int32Array(w.memory.buffer);
  const load = g => mem().set(g, w.input() / 4);
  const solution = () => Array.from(mem().subarray(w.output() / 4, w.output() / 4 + 81));

  // The browser clock is too coarse to time one solve, so solve the same puzzle in a loop inside the wasm,
  // doubling the count until the loop takes at least 40 ms.
  function timeSolve() {
    let n = 16, ms = 0;
    for (;;) {
      const t = performance.now();
      w.bench(n);
      ms = performance.now() - t;
      if (ms >= 40 || n >= 1 << 22) break;
      n *= 2;
    }
    return { us: ms * 1000 / n, runs: n };
  }

  // Generator, as in gendata.cpp: fill the three diagonal boxes (they cannot clash) with random permutations, let the
  // solver complete the grid, then blank cells in random order, keeping each blank only if the solution stays unique.
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const range = n => Array.from({ length: n }, (_, i) => i);
  function generate(target) {
    const g = new Array(81).fill(0);
    for (let b = 0; b < 3; b++) {
      const digits = shuffle(range(9).map(d => d + 1));
      digits.forEach((d, k) => { g[(b * 3 + Math.floor(k / 3)) * 9 + b * 3 + k % 3] = d; });
    }
    load(g); w.solve();
    const full = solution(), puzzle = full.slice();
    let left = 81, checks = 0;
    for (const i of shuffle(range(81))) {
      if (left === target) break;
      const kept = puzzle[i];
      puzzle[i] = 0;
      load(puzzle); checks++;
      if (w.count(2) === 1) left--; else puzzle[i] = kept;
    }
    return { puzzle, full, left, checks };
  }

  // ---------------------------------------------------------------------------
  // Controls and the caption
  // ---------------------------------------------------------------------------
  function setCaption(html, error = false) {
    caption.innerHTML = html;
    caption.classList.toggle('error', error);
  }
  const fmt = us => us < 10 ? us.toFixed(2) : us < 100 ? us.toFixed(1) : Math.round(us).toLocaleString();
  function describeClues(note = '') {
    const n = clues().filter(v => v).length;
    setCaption(n ? `${note}${plural(n, 'clue')}. Press <b>Solve</b>, or <b>Watch it work</b>.`
                 : 'An empty grid. Type clues, or make a new puzzle.');
  }

  let target = 0;
  const picker = $('puzzle'), famous = $('famous');
  EXAMPLES.forEach((ex, k) => {
    const o = document.createElement('option');
    o.value = 'ex' + k; o.textContent = cap(ex.name);
    famous.appendChild(o);
  });
  let lastLevel = picker.value;
  picker.addEventListener('change', () => {
    const v = picker.value;
    if (v.startsWith('ex')) {
      const ex = EXAMPLES[+v.slice(2)];
      stopWatching();
      show([...ex.grid].map(ch => /[1-9]/.test(ch) ? +ch : 0));
      describeClues(`${cap(ex.note)}. `);
    } else { lastLevel = v; target = +v; buttons.generate.click(); }
  });

  // The explanation beside the grid: closed until asked for, open while a replay runs.
  const explain = $('explain');
  const syncExplain = () => {
    $('explainTitle').textContent = watching ? 'What this step does' : 'How it works';
    $('explainHint').textContent = explain.open ? 'hide' : 'show';
  };
  explain.addEventListener('toggle', () => { syncExplain(); fitPanel(); });
  function openExplain(on) { explain.open = on; syncExplain(); fitPanel(); }

  // While a replay runs, the explanation keeps the height of the column beside it and scrolls, so nothing
  // below it moves from step to step.
  const play = document.querySelector('.play');
  function fitPanel() {
    if (!watching) { panel.style.height = ''; return; }
    if (!explain.open) return;
    if (matchMedia('(max-width: 1000px)').matches) { panel.style.height = '420px'; return; }
    panel.style.height = '0px';
    const chrome = explain.offsetHeight;
    panel.style.height = `${Math.max(240, play.offsetHeight - chrome)}px`;
  }

  buttons.generate.addEventListener('click', () => {
    stopWatching();
    if (picker.value !== lastLevel) picker.value = lastLevel;
    target = +lastLevel;
    let r = generate(target);
    for (let tries = 0; target && r.left !== target && tries < 50; tries++) r = generate(target);
    show(r.puzzle);
    setCaption('');
  });

  buttons.solve.addEventListener('click', () => {
    stopWatching();
    const g = clues();
    if (markClashes()) { setCaption('<em>No solution.</em> The clues shown inverted repeat a digit in a row, column or box.', true); return; }
    load(g);
    if (!w.solve()) { setCaption('<em>No solution.</em> These clues cannot all be kept at once.', true); return; }
    const sol = solution(), guesses = w.guesses(), count = w.count(2);
    const { us, runs } = timeSolve();
    show(g, sol);
    const unique = count === 1 ? 'The solution is unique' : '<em>This puzzle has more than one solution</em>; here is one';
    setCaption(`Solved in <em>${fmt(us)} µs</em>, ${guesses ? `with ${plural(guesses, 'guess')}` : 'without guessing'}. ` +
      `${unique}. <span class="note">Mean of ${runs.toLocaleString()} runs in this browser.</span>`);
  });

  buttons.clear.addEventListener('click', () => { stopWatching(); show(new Array(81).fill(0)); describeClues(); cells[0].focus(); });

  // ===========================================================================
  // THE REPLAY
  // fastbandtrace.wasm walks FastBandSolver's search, propagate, update and updateBand line for line, calling the
  // real helpers, and records an event after every step that changes something. Each event is 45 uint32s: what
  // happened, plus all 27 masks (valueToBand) and the 3 unsolved masks after it. It checks every step against the
  // real solver; mismatches() must be 0.
  // ===========================================================================
  const KIND = { LOAD: 0, BAND_RULE: 1, STACK_RULE: 2, ROW_SINGLE: 3, NAKED_SINGLE: 4, GUESS: 5, BACKTRACK: 6, CONTRADICTION: 7, SOLVED: 8 };
  const F = { kind: 0, digit: 1, band: 2, cell: 3, depth: 4, node: 5, parent: 6, choice: 7, other: 8, count: 9, score: 10,
              a: 11, b: 12, c: 13, d: 14, masks: 15, unsolved: 42, words: 45 };
  const STYLE = [
    { name: 'clues placed', color: '#000000', h: 14 },
    { name: 'band rule', color: '#b8b8b8', h: 7 },
    { name: 'stack rule', color: '#8f8f8f', h: 7 },
    { name: 'row single', color: '#5c5c5c', h: 10 },
    { name: 'naked single', color: '#2e2e2e', h: 10 },
    { name: 'guess', color: '#000000', h: 16 },
    { name: 'back up', color: '#c4c4c4', h: 12 },
    { name: 'dead end', color: '#000000', h: 16 },
    { name: 'solved', color: '#000000', h: 18 },
    { name: 'other value', color: '#a0a0a0', h: 12 },
  ];
  const OTHER_VALUE = 9;
  // a two-candidate cell's second value, tried only after the first failed: forced, not a guess
  const isOtherValue = i => E(i, F.kind) === KIND.GUESS && E(i, F.choice) > 0 && E(i, F.count) === 2;
  const styleOf = i => STYLE[isOtherValue(i) ? OTHER_VALUE : E(i, F.kind)];

  let T = null;          // the trace module
  let R = null;          // the current recording
  let at = 0;            // the event shown
  let watching = false, playing = false, speed = 10;

  async function loadTracer() {
    if (T) return T;
    const bytes = await (await fetch('fastbandtrace.wasm')).arrayBuffer();
    T = (await WebAssembly.instantiate(bytes)).instance.exports;
    return T;
  }

  function record(grid) {
    new Int32Array(T.memory.buffer).set(grid, T.input() / 4);
    const n = T.trace(1);
    if (T.eventWords() !== F.words) throw new Error('trace layout changed');
    const ev = new Uint32Array(T.memory.buffer, T.events(), n * F.words).slice();
    let guessRecords = 0;
    for (let i = 0; i < n; i++) if (ev[i * F.words] === KIND.GUESS && ev[i * F.words + F.d] !== 0xffffffff)
      guessRecords = Math.max(guessRecords, ev[i * F.words + F.d] + 1);
    const scores = new Uint8Array(T.memory.buffer, T.scores(), guessRecords * 81).slice();
    return { n, ev, scores, clues: grid.slice(), mismatches: T.mismatches(), truncated: !!T.truncated(), guesses: T.guesses() };
  }

  // event accessors
  const E = (i, f) => R.ev[i * F.words + f];
  const mask = (i, digit, band) => R.ev[i * F.words + F.masks + digit * 3 + band];
  const unsolvedMask = (i, band) => R.ev[i * F.words + F.unsolved + band];
  const has = (i, digit, c) => mask(i, digit, Math.floor(c / 27)) >>> (c % 27) & 1;
  const isUnsolved = (i, c) => unsolvedMask(i, Math.floor(c / 27)) >>> (c % 27) & 1;
  const placedValue = (i, c) => { for (let d = 0; d < 9; d++) if (has(i, d, c)) return d + 1; return 0; };

  // the search tree, from the GUESS events
  function buildTree() {
    const nodes = new Map([[0, { id: 0, parent: -1, depth: 0, cell: -1, value: 0, ev: 0, children: [], last: 0 }]]);
    let solvedAt = -1;
    for (let i = 0; i < R.n; i++) {
      if (E(i, F.kind) === KIND.GUESS) {
        const node = { id: E(i, F.node), parent: E(i, F.parent), depth: E(i, F.depth), cell: E(i, F.cell),
                       value: E(i, F.digit) + 1, choice: E(i, F.choice), ev: i, children: [], last: i,
                       guess: !isOtherValue(i) };
        nodes.set(node.id, node);
        nodes.get(node.parent)?.children.push(node);
      }
      if (E(i, F.kind) === KIND.SOLVED && solvedAt < 0) solvedAt = i;
      // the last event in each node's subtree: after it, the node is finished
      for (let id = E(i, F.node); id >= 0; id = nodes.get(id)?.parent ?? -1) nodes.get(id).last = i;
    }
    const onSolution = new Set();
    if (solvedAt >= 0) for (let id = E(solvedAt, F.node); id >= 0; id = nodes.get(id).parent) onSolution.add(id);
    R.nodes = nodes; R.onSolution = onSolution; R.solvedAt = solvedAt;
  }
  // the guesses on the path to the node of event i: their cells are drawn as guesses. A forced second value is not one
  function guessCells(i) {
    const cellsOnPath = new Set();
    for (let id = E(i, F.node); id > 0; id = R.nodes.get(id).parent) if (R.nodes.get(id).guess) cellsOnPath.add(R.nodes.get(id).cell);
    return cellsOnPath;
  }

  buttons.watch.addEventListener('click', async () => {
    if (watching) { stopWatching(); return; }
    const g = clues();
    if (markClashes()) { setCaption('<em>No solution.</em> The clues shown inverted repeat a digit in a row, column or box, so there is nothing to watch.', true); return; }
    if (!g.some(v => v)) { setCaption('Type some clues or make a new puzzle first.'); return; }
    try { await loadTracer(); } catch { setCaption('The replay could not be loaded in this browser.', true); return; }
    R = record(g);
    if (R.mismatches) { setCaption('<em>The recording did not match the solver</em>, so it is not shown.', true); R = null; return; }
    buildTree();
    load(g);
    R.timing = timeSolve();
    show(g);
    watching = true;
    document.body.classList.add('watching');
    cells.forEach(c => { c.readOnly = true; c.tabIndex = -1; });
    if (cells.includes(document.activeElement)) document.activeElement.blur();
    highlightPeers(-1);
    buttons.watch.textContent = 'Stop watching';
    openExplain(true);
    $('replay').hidden = false;
    buildMemory();
    buildTree2();
    drawTimeline();
    // about 40 seconds for the whole replay, at one of the fixed speeds
    speed = SPEEDS.reduce((best, s) => Math.abs(R.n / s - 40) < Math.abs(R.n / best - 40) ? s : best, SPEEDS[0]);
    drawSpeeds();
    go(0);
    fitPanel();
    setPlaying(true);
  });

  function stopWatching() {
    if (!watching) return;
    watching = false;
    setPlaying(false);
    document.body.classList.remove('watching');
    cells.forEach(c => { c.readOnly = false; c.tabIndex = 0; });
    buttons.watch.textContent = 'Watch it work';
    openExplain(false);
    $('replay').hidden = true;
    panel.innerHTML = introHTML;
    rowLabels.concat(colLabels).forEach(l => l.classList.remove('on'));
    describeClues();
  }
  $('stopWatching').addEventListener('click', stopWatching);

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------
  const SPEEDS = [1, 3, 10, 30, 100];
  function drawSpeeds() {
    const box = $('speeds');
    box.innerHTML = '';
    for (const s of SPEEDS) {
      const b = document.createElement('button');
      b.textContent = `${s}/s`;
      b.setAttribute('aria-pressed', s === speed);
      b.setAttribute('aria-label', `${s} steps a second`);
            b.addEventListener('click', () => { speed = s; drawSpeeds(); });
      box.appendChild(b);
    }
  }
  let lastTick = 0, carry = 0;
  function setPlaying(p) {
    playing = p && watching;
    for (const el of [panel, caption]) el.setAttribute('aria-live', playing ? 'off' : 'polite');
    $('playPause').textContent = playing ? '❚❚ Pause' : '▶ Play';
    if (playing) { if (at >= R.n - 1) go(0); lastTick = performance.now(); carry = 0; requestAnimationFrame(tick); }
  }
  function tick(now) {
    if (!playing) return;
    carry += (now - lastTick) / 1000 * speed;
    lastTick = now;
    if (carry >= 1) {
      const steps = Math.floor(carry);
      carry -= steps;
      go(Math.min(R.n - 1, at + steps));
      if (at >= R.n - 1) { setPlaying(false); return; }
    }
    requestAnimationFrame(tick);
  }
  $('playPause').addEventListener('click', () => setPlaying(!playing));
  $('back').addEventListener('click', () => { setPlaying(false); go(Math.max(0, at - 1)); });
  $('forward').addEventListener('click', () => { setPlaying(false); go(Math.min(R.n - 1, at + 1)); });
  $('toStart').addEventListener('click', () => { setPlaying(false); go(0); });
  $('toEnd').addEventListener('click', () => { setPlaying(false); go(R.n - 1); });
  $('nextGuess').addEventListener('click', () => {
    setPlaying(false);
    let i = at + 1;
    while (i < R.n - 1 && ![KIND.GUESS, KIND.CONTRADICTION, KIND.SOLVED].includes(E(i, F.kind))) i++;
    go(Math.min(i, R.n - 1));
  });
  document.addEventListener('keydown', e => {
    if (!watching || e.target.tagName === 'BUTTON' && e.key === ' ') return;
    if (e.key === ' ') { e.preventDefault(); setPlaying(!playing); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); go(Math.min(R.n - 1, at + 1)); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); go(Math.max(0, at - 1)); }
  });

  // ---------------------------------------------------------------------------
  // The timeline: one tick per event, the guess depth drawn above
  // ---------------------------------------------------------------------------
  const timelineBox = $('timelineBox'), timeline = $('timeline'), playhead = $('playhead');
  const legend = $('legend');
  const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  function drawLegend() {
    legend.innerHTML = [...STYLE.slice(1, 6), STYLE[OTHER_VALUE], ...STYLE.slice(6, 9)]
      .map(s => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join('') +
      '<span><i style="background:none;border-top:2px solid var(--muted);border-radius:0;height:0;width:14px;vertical-align:middle"></i>depth (levels)</span>';
  }

  // Light and dark: the step colours used on the canvas and in the legend, and the toggle in the header bar
  const LIGHT = STYLE.map(s => s.color);
  const DARK = ['#ffffff', '#474747', '#707070', '#a3a3a3', '#d1d1d1', '#ffffff', '#454545', '#ffffff', '#ffffff', '#5f5f5f'];
  const themeButton = $('theme');
  function applyTheme() {
    const dark = document.documentElement.dataset.theme === 'dark';
    STYLE.forEach((s, k) => { s.color = (dark ? DARK : LIGHT)[k]; });
    themeButton.textContent = dark ? 'Light mode' : 'Dark mode';
    drawLegend();
    if (R) { drawTimeline(); go(at); }
  }
  themeButton.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch {}
    applyTheme();
  });
  applyTheme();
  function drawTimeline() {
    if (!R) return;
    const dpr = window.devicePixelRatio || 1, wpx = timeline.clientWidth, hpx = timeline.clientHeight;
    timeline.width = wpx * dpr; timeline.height = hpx * dpr;
    const ctx = timeline.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, wpx, hpx);
    const x = i => (i + .5) / R.n * wpx;
    const base = hpx - 20;
    let maxDepth = 1;
    for (let i = 0; i < R.n; i++) maxDepth = Math.max(maxDepth, E(i, F.depth));
    // ticks
    for (let i = 0; i < R.n; i++) {
      const s = styleOf(i);
      ctx.fillStyle = s.color;
      ctx.globalAlpha = R.n > 1500 ? .55 : .85;
      ctx.fillRect(x(i) - Math.max(.5, Math.min(2, wpx / R.n / 2)), base + 2, Math.max(1, Math.min(4, wpx / R.n)), s.h);
    }
    ctx.globalAlpha = 1;
    // depth: a stepped line, deeper is lower
    ctx.strokeStyle = cssVar('--muted'); ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < R.n; i++) {
      const y = 4 + E(i, F.depth) / maxDepth * (base - 10);
      if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(x(i) - wpx / R.n / 2, y);
      ctx.lineTo(x(i) + wpx / R.n / 2, y);
    }
    ctx.stroke();
    ctx.strokeStyle = cssVar('--line'); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, base + .5); ctx.lineTo(wpx, base + .5); ctx.stroke();
  }
  let scrubbing = false;
  const scrubTo = e => {
    const r = timelineBox.getBoundingClientRect();
    go(Math.max(0, Math.min(R.n - 1, Math.floor((e.clientX - r.left) / r.width * R.n))));
  };
  timelineBox.addEventListener('pointerdown', e => { if (!R) return; scrubbing = true; setPlaying(false); timelineBox.setPointerCapture(e.pointerId); scrubTo(e); });
  timelineBox.addEventListener('pointermove', e => { if (scrubbing) scrubTo(e); });
  timelineBox.addEventListener('pointerup', () => { scrubbing = false; });

  // ---------------------------------------------------------------------------
  // Fig. 3, the search tree: leaves left to right in search order, one row per guess depth
  // ---------------------------------------------------------------------------
  const SVG = 'http://www.w3.org/2000/svg';
  const svgEl = (name, attrs, parent) => {
    const el = document.createElementNS(SVG, name);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    parent?.appendChild(el);
    return el;
  };
  function buildTree2() {
    const tree = $('tree');
    tree.innerHTML = '';
    let leaves = 0, maxDepth = 0;
    const place = node => {
      maxDepth = Math.max(maxDepth, node.depth);
      if (!node.children.length) { node.x = leaves++; return; }
      node.children.forEach(place);
      node.x = (node.children[0].x + node.children.at(-1).x) / 2;
    };
    const root = R.nodes.get(0);
    place(root);
    const width = 560, gapX = Math.min(22, (width - 20) / Math.max(1, leaves - 1)), gapY = 26;
    const usedWidth = gapX * Math.max(0, leaves - 1);
    const left = (width - usedWidth) / 2;
    const height = 24 + maxDepth * gapY + 14;
    tree.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const pos = node => [left + node.x * gapX, 14 + node.depth * gapY];
    const edges = svgEl('g', {}, tree), dots = svgEl('g', {}, tree);
    const r = Math.max(1.8, Math.min(4.5, gapX * .38));
    for (const node of R.nodes.values()) {
      const [x, y] = pos(node);
      if (node.parent >= 0) {
        const [px, py] = pos(R.nodes.get(node.parent));
        node.edge = svgEl('line', { x1: px, y1: py, x2: x, y2: y, class: 'edge' }, edges);
      }
      node.dot = svgEl('circle', { cx: x, cy: y, r: node.id === 0 ? r + .5 : r, class: 'node' }, dots);
      const title = svgEl('title', {}, node.dot);
      title.textContent = node.id === 0 ? 'the puzzle, before any guess'
        : `${cellName(node.cell)} = ${node.value}, ${node.guess ? 'a guess' : 'the other value, once the first failed'}, level ${node.depth}`;
      node.dot.addEventListener('click', () => { setPlaying(false); go(node.ev); });
    }
    R.cursor = svgEl('circle', { r: r + 3.5, class: 'cur' }, tree);
    R.pos = pos;
  }
  function drawTree(i) {
    for (const node of R.nodes.values()) {
      const seen = node.ev <= i;
      const finished = node.last < i;
      const cls = node.id === 0 ? 'node root'
        : !seen ? 'node'
        : R.onSolution.has(node.id) && R.solvedAt <= i ? 'node sol'
        : finished && !R.onSolution.has(node.id) ? 'node dead' : 'node seen';
      node.dot.setAttribute('class', cls + (seen && !node.guess && cls === 'node seen' ? ' other' : ''));
      if (node.edge) node.edge.setAttribute('class', !seen ? 'edge' : R.onSolution.has(node.id) && R.solvedAt <= i ? 'edge sol' : 'edge seen');
    }
    const [x, y] = R.pos(R.nodes.get(E(i, F.node)));
    R.cursor.setAttribute('cx', x); R.cursor.setAttribute('cy', y);
  }

  // ---------------------------------------------------------------------------
  // Fig. 4, the 27 masks: a row per value, a strip per band, bit 26 on the left
  // ---------------------------------------------------------------------------
  const BIT = 5.2, TRIAD_GAP = 1.4, ROW_GAP = 3.2, BAND_GAP = 14, LEFT = 40, TOP = 18, LINE = 13;
  const stripWidth = 27 * BIT + 6 * TRIAD_GAP + 2 * ROW_GAP;
  // x offset of bit `bit` inside a strip: bit 26 first
  const bitX = bit => {
    const k = 26 - bit, rowIndex = Math.floor(k / 9), inRow = k % 9;
    return k * BIT + rowIndex * ROW_GAP + (rowIndex * 2 + Math.floor(inRow / 3)) * TRIAD_GAP;
  };
  let memRects = null, memFocus = null, memLabels = null;
  function buildMemory() {
    const m = $('memory');
    m.innerHTML = '';
    const width = LEFT + 3 * stripWidth + 2 * BAND_GAP, height = TOP + 9 * LINE;
    m.setAttribute('viewBox', `0 0 ${width} ${height}`);
    memRects = []; memLabels = [];
    for (let band = 0; band < 3; band++) {
      const t = svgEl('text', { x: LEFT + band * (stripWidth + BAND_GAP), y: 10 }, m);
      t.textContent = `band ${band} · rows ${band * 3}–${band * 3 + 2}`;
    }
    for (let digit = 0; digit < 9; digit++) {
      const label = svgEl('text', { x: 0, y: TOP + digit * LINE + BIT + 1.5 }, m);
      label.textContent = `value ${digit + 1}`;
      memLabels.push(label);
      for (let band = 0; band < 3; band++) {
        const x0 = LEFT + band * (stripWidth + BAND_GAP);
        for (let bit = 26; bit >= 0; bit--) {
          memRects[(digit * 3 + band) * 27 + bit] =
            svgEl('rect', { x: x0 + bitX(bit), y: TOP + digit * LINE, width: BIT - .6, height: BIT * 1.45 }, m);
        }
      }
    }
    memFocus = svgEl('rect', { class: 'focus', height: BIT * 1.45 + 3, y: 0, x: 0, width: 0 }, m);
  }
  function drawMemory(i) {
    const prev = i > 0 && E(i, F.kind) !== KIND.BACKTRACK ? i - 1 : -1;
    for (let digit = 0; digit < 9; digit++) for (let band = 0; band < 3; band++) {
      const now = mask(i, digit, band), before = prev >= 0 ? mask(prev, digit, band) : now, uns = unsolvedMask(i, band);
      for (let bit = 0; bit < 27; bit++) {
        const on = now >>> bit & 1;
        const cls = on ? (uns >>> bit & 1 ? `b1 r${Math.floor(bit / 9)}` : 'bp') : (before >>> bit & 1 ? 'bx' : 'b0');
        const rect = memRects[(digit * 3 + band) * 27 + bit];
        if (rect.getAttribute('class') !== cls) rect.setAttribute('class', cls);
      }
    }
    const kind = E(i, F.kind), digit = E(i, F.digit), band = E(i, F.band);
    const focusBand = [KIND.BAND_RULE, KIND.ROW_SINGLE, KIND.NAKED_SINGLE, KIND.GUESS].includes(kind)
      || kind === KIND.CONTRADICTION && E(i, F.choice) === 0;
    memLabels.forEach((l, d) => l.setAttribute('class', (focusBand || kind === KIND.STACK_RULE) && d === digit ? 'on' : ''));
    if (focusBand) {
      Object.assign(memFocus.style, { display: '' });
      memFocus.setAttribute('x', LEFT + band * (stripWidth + BAND_GAP) - 1.5);
      memFocus.setAttribute('y', TOP + digit * LINE - 1.5);
      memFocus.setAttribute('width', stripWidth + 2.4);
    } else if (kind === KIND.STACK_RULE) {
      memFocus.style.display = '';
      memFocus.setAttribute('x', LEFT - 1.5);
      memFocus.setAttribute('y', TOP + digit * LINE - 1.5);
      memFocus.setAttribute('width', 3 * stripWidth + 2 * BAND_GAP + 2.4);
    } else memFocus.style.display = 'none';
  }

  // ---------------------------------------------------------------------------
  // The grid during the replay
  // ---------------------------------------------------------------------------
  function drawGrid(i) {
    const kind = E(i, F.kind), digit = E(i, F.digit), band = E(i, F.band), cell = E(i, F.cell);
    const prev = i > 0 && kind !== KIND.BACKTRACK ? i - 1 : -1;
    const onPath = guessCells(i);
    // the value and bands the step is about: their candidates are tinted
    const focusDigit = [KIND.BAND_RULE, KIND.STACK_RULE, KIND.ROW_SINGLE].includes(kind) || kind === KIND.CONTRADICTION && E(i, F.choice) === 0 ? digit : -1;
    const focusBands = kind === KIND.STACK_RULE ? [0, 1, 2] : focusDigit >= 0 ? [band] : [];
    const scoreIndex = kind === KIND.GUESS && E(i, F.choice) === 0 && E(i, F.count) === 2 ? E(i, F.d) : 0xffffffff;
    for (let c = 0; c < 81; c++) {
      const o = overlayCells[c], cb = Math.floor(c / 27);
      let cls = 'oc';
      if (!isUnsolved(i, c)) {
        const v = placedValue(i, c);
        const kindOfCell = R.clues[c] ? 'clue' : onPath.has(c) ? 'guess' : 'forced';
        const fresh = prev >= 0 && isUnsolved(prev, c);
        o.big.className = `big ${kindOfCell}${fresh ? ' fresh' : ''}`;
        if (o.big.textContent !== String(v) || fresh) { o.big.textContent = v; if (fresh) { o.big.style.animation = 'none'; o.big.offsetWidth; o.big.style.animation = ''; } }
        o.pm.forEach(s => { s.textContent = ''; s.className = ''; });
        if (kindOfCell === 'guess') cls += ' guesscell';
      } else {
        o.big.textContent = ''; o.big.className = 'big';
        for (let d = 0; d < 9; d++) {
          const s = o.pm[d], on = has(i, d, c), was = prev >= 0 && has(prev, d, c);
          if (on) { s.textContent = d + 1; s.className = d === focusDigit ? 'f' : ''; }
          else if (was) { s.textContent = d + 1; s.className = 'gone'; }
          else { s.textContent = ''; s.className = ''; }
        }
        if (focusDigit >= 0 && focusBands.includes(cb) && has(i, focusDigit, c)) cls += ' cand';
      }
      if (cell === c) cls += kind === KIND.GUESS && !isOtherValue(i) ? ' here g' : kind === KIND.CONTRADICTION ? ' here x' : ' here';
      // chooseGuessCell's candidates: the two-candidate cells, with their peerScore
      if (scoreIndex !== 0xffffffff && R.scores[scoreIndex * 81 + c] !== 255) {
        cls += ' pair';
        if (!o.score) { o.score = document.createElement('div'); o.score.className = 'score'; o.el.appendChild(o.score); }
        o.score.textContent = R.scores[scoreIndex * 81 + c];
        o.score.style.display = '';
      } else if (o.score) o.score.style.display = 'none';
      if (o.el.className !== cls) o.el.className = cls;
    }
    // the rows and columns the step is about
    const rowsOn = new Set(), colsOn = new Set();
    if (focusDigit >= 0) for (const b of focusBands) for (let r = 0; r < 3; r++) rowsOn.add(b * 3 + r);
    if (kind === KIND.STACK_RULE) { rowsOn.clear(); }
    if (cell < 81) { rowsOn.add(row(cell)); colsOn.add(col(cell)); }
    rowLabels.forEach((l, k) => l.classList.toggle('on', rowsOn.has(k)));
    colLabels.forEach((l, k) => l.classList.toggle('on', colsOn.has(k)));
  }

  // ---------------------------------------------------------------------------
  // Fig. 2, the panel: what the step did, in the code's terms, with the values the code computed
  // ---------------------------------------------------------------------------
  const rowsOfBand = b => `r${b * 3}–r${b * 3 + 2}`;
  const valueName = d => `value ${d + 1}`;
  const maskName = (d, b) => `valueToBand[${d}][${b}]`;
  // the cells of a band mask, as names
  const bandCellNames = (band, bits) => bitsOf(bits).map(bit => cellName(band * 27 + bit));

  // a 27-bit band mask drawn as in the paper: bit 26 on the left, the three rows apart, triads apart.
  // before: bits it had a step ago are drawn solid. mark: bits to outline
  function strip(name, maskNow, { before = maskNow, mark = 0, tint = true } = {}) {
    let bits = '', nums = '';
    for (let r = 2; r >= 0; r--) {
      bits += '<span class="row">'; nums += '<span class="row">';
      for (let t = 2; t >= 0; t--) {
        bits += '<span class="tri">'; nums += '<span class="tri">';
        for (let k = 2; k >= 0; k--) {
          const bit = r * 9 + t * 3 + k, on = maskNow >>> bit & 1, cut = !on && (before >>> bit & 1);
          const cls = `bit${tint ? ' r' + r : ''}${on ? ' on' : ''}${cut ? ' cut' : ''}${mark >>> bit & 1 ? ' mark' : ''}`;
          bits += `<span class="${cls}" title="bit ${bit}: ${cellName(bit)} of the band">${on ? 1 : 0}</span>`;
          nums += `<span>${bit}</span>`;
        }
        bits += '</span>'; nums += '</span>';
      }
      bits += '</span>'; nums += '</span>';
    }
    return `<div class="strip"><div class="name">${name}</div><div><div class="bitnums">${nums}</div><div class="bits">${bits}</div></div>` +
      `<div class="lit">${binary(maskNow, 27)}</div></div>`;
  }

  // a 3 x 3 table of bits, bit row * 3 + column, as both rules build them
  function table3(title, bits, kept, rowNames, colNames, caption) {
    let html = `<div class="table3"><span></span>${colNames.map(n => `<span class="h">${n}</span>`).join('')}`;
    for (let r = 0; r < 3; r++) {
      html += `<span class="rh">${rowNames[r]}</span>`;
      for (let c = 0; c < 3; c++) {
        const bit = r * 3 + c, one = bits >>> bit & 1, k = kept >>> bit & 1;
        html += `<span class="e${one ? ' one' : ''}${k ? ' kept' : ''}${one && !k ? ' drop' : ''}" title="bit ${bit}">${one}</span>`;
      }
    }
    return html + `<span class="t">${caption}</span></div>`;
  }

  // the six pairings, drawn on the 3 x 3 table; those whose three entries are all 1 fit
  const PERMUTATIONS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  function permutations(bits, kept) {
    let union = 0, html = '<div class="perms">';
    for (const p of PERMUTATIONS) {
      const permutation = 1 << p[0] | 1 << (3 + p[1]) | 1 << (6 + p[2]);
      const fits = (bits & permutation) === permutation;
      if (fits) union |= permutation;
      html += `<div class="perm${fits ? ' fits' : ''}" title="row 0 → ${p[0]}, row 1 → ${p[1]}, row 2 → ${p[2]}">`;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        const inP = permutation >>> (r * 3 + c) & 1;
        html += `<i class="${inP ? 'p' : ''}${inP && !(bits >>> (r * 3 + c) & 1) ? ' miss' : ''}"></i>`;
      }
      html += '</div>';
    }
    if (union !== kept) console.warn('PERMUTATION_UNION drawn differs from the solver\'s', union, kept);
    const n = PERMUTATIONS.filter(p => { const q = 1 << p[0] | 1 << (3 + p[1]) | 1 << (6 + p[2]); return (bits & q) === q; }).length;
    return html + `</div><div class="permcap">The six one-to-one pairings. ${n === 0 ? 'None fits' : n === 1 ? 'One fits' : `${n} fit`} (outlined and filled); a hollow square is a 0 that rules a pairing out. <code>PERMUTATION_UNION</code> is the union of the ones that fit.</div>`;
  }

  // what the step removed from the masks, as "value v at cell" pairs, grouped by value
  function removedSince(i) {
    if (i === 0 || E(i, F.kind) === KIND.BACKTRACK) return [];
    const out = [];
    for (let d = 0; d < 9; d++) for (let c = 0; c < 81; c++) if (has(i - 1, d, c) && !has(i, d, c) && isUnsolved(i - 1, c)) out.push({ d, c });
    return out;
  }
  const removedText = items => {
    const byValue = new Map();
    for (const { d, c } of items) { if (!byValue.has(d)) byValue.set(d, []); byValue.get(d).push(cellName(c)); }
    return list([...byValue].map(([d, names]) => `${d + 1} from ${list(names)}`));
  };

  function heading(kind, sub) {
    const s = STYLE[kind];
    return `<h2><span class="k" style="background:${s.color}"></span>${s.name}<span class="sub">${sub}</span></h2>`;
  }

  function drawPanel(i) {
    const kind = E(i, F.kind), digit = E(i, F.digit), band = E(i, F.band), cell = E(i, F.cell);
    const depth = E(i, F.depth), a = E(i, F.a), b = E(i, F.b), c = E(i, F.c);
    const where = `step ${(i + 1).toLocaleString()} of ${R.n.toLocaleString()}${depth ? ` · ${plural(depth, 'level')} deep` : ''}`;
    let html = '';
    const removed = removedSince(i);

    if (kind === KIND.LOAD) {
      const n = R.clues.filter(v => v).length;
      let candidates = 0;
      for (let cc = 0; cc < 81; cc++) if (isUnsolved(i, cc)) for (let d = 0; d < 9; d++) candidates += has(i, d, cc);
      html = heading(kind, where) +
        `<p style="margin-top:10px"><code>load</code> starts from the empty board, every value possible in every cell (all 27 masks
        <code>${binary((1 << 27) - 1, 27)}</code>), and calls <code>place</code> for each of the ${n} clues. <code>place</code> takes the
        other values out of the clue’s cell, and the clue’s value out of the rest of its row and box (its own band) and its
        column (the other two bands). ${candidates.toLocaleString()} candidates are left in the ${81 - n} empty cells.</p>
        <p>Nothing has been deduced yet. Every mask now differs from <code>checked</code>, which starts at 0, so <code>update</code>
        will run the rules on all 27.</p>`;
    } else if (kind === KIND.BAND_RULE || kind === KIND.CONTRADICTION && E(i, F.choice) === 0) {
      const dead = kind === KIND.CONTRADICTION;
      const keptBits = dead ? 0 : c;
      const prunedTriads = [];
      for (let r = 0; r < 3; r++) for (let bx = 0; bx < 3; bx++)
        if ((b >>> (r * 3 + bx) & 1) && !(keptBits >>> (r * 3 + bx) & 1)) prunedTriads.push(`(row ${r}, box ${bx})`);
      html = heading(kind, `${valueName(digit)} · band ${band}, rows ${rowsOfBand(band)} · ${where}`) +
        `<p style="margin-top:10px">${dead
          ? `<code>updateBand&lt;${band}&gt;</code> finds no way to place ${digit + 1} in this band. Its three rows must take three different boxes, and no pairing of rows with boxes uses only triads where ${digit + 1} can still go. <code>bandCells</code> becomes 0: a contradiction, so this branch of the search is dead.`
          : `In the finished grid ${digit + 1} is once in each row of band ${band} and once in each box, so its three rows pair one-to-one with the three boxes. ${prunedTriads.length === 1 ? 'The triad' : 'The triads'} ${list(prunedTriads)} ${prunedTriads.length === 1 ? 'is' : 'are'} on no pairing that fits, so ${prunedTriads.length === 1 ? 'its' : 'their'} ${removed.length === 1 ? 'candidate goes' : 'candidates go'}: ${list(removed.map(x => cellName(x.c)))}.`}</p>
        <div class="detail">
          ${strip(`bandCells = ${maskName(digit, band)}`, a)}
          <div class="tables">
            ${table3('', b, keptBits, ['row 0', 'row 1', 'row 2'], ['box 0', 'box 1', 'box 2'],
              `boxCandidates = ${binary(b, 9)}<br>kept = PERMUTATION_UNION[…] = ${binary(keptBits, 9)}`)}
            <div style="flex:1;min-width:220px">${permutations(b, keptBits)}</div>
          </div>
          ${dead ? '' : strip('bandCells &amp;= POSSIBLE_CELLS[boxCandidates]', mask(i, digit, band), { before: a })}
        </div>`;
    } else if (kind === KIND.STACK_RULE) {
      const tables = [];
      for (let s = 0; s < 3; s++) {
        const cand = a >>> (9 * s) & 511, kept = b >>> (9 * s) & 511;
        const cols = [0, 1, 2].map(j => `c${s * 3 + j}`);
        tables.push(`<div style="${cand === kept ? 'opacity:.45' : ''}">${table3('', cand, kept, ['band 0', 'band 1', 'band 2'], cols,
          `stack ${s}: columnCandidates<br>= ${binary(cand, 9)}<br>kept = ${binary(kept, 9)}`)}</div>`);
      }
      const prunedPairs = [];
      for (let s = 0; s < 3; s++) for (let bd = 0; bd < 3; bd++) for (let j = 0; j < 3; j++) {
        const bit = 9 * s + bd * 3 + j;
        if ((a >>> bit & 1) && !(b >>> bit & 1)) prunedPairs.push(`column ${s * 3 + j} in band ${bd}`);
      }
      html = heading(kind, `${valueName(digit)} · ${where}`) +
        `<p style="margin-top:10px">The band rule turned sideways. Checking band ${band} changed the columns where ${digit + 1}
        can go, so <code>stackRule</code> runs. In each stack of three boxes, ${digit + 1} is once in each of the stack’s columns and
        once in each band, so the bands pair one-to-one with the columns. ${cap(list(prunedPairs))} ${prunedPairs.length === 1 ? 'is' : 'are'} on no pairing,
        so ${digit + 1} goes from ${list(removed.map(x => cellName(x.c)))}.</p>
        <div class="detail"><div class="tables">${tables.join('')}</div>
        <p class="permcap">Rows are bands, columns are the stack’s columns; a 1 means the band still has a candidate in that column. Outlined: on some pairing, kept. Solid: on none, cleared from every cell of that column in that band. Faded stacks changed nothing.</p>
        ${[0, 1, 2].map(bd => strip(maskName(digit, bd), mask(i, digit, bd), { before: mask(i - 1, digit, bd) })).join('')}</div>`;
    } else if (kind === KIND.ROW_SINGLE) {
      const placed = bandCellNames(band, a);
      const rows = bitsOf(b).map(r => `row ${r}`);
      html = heading(kind, `${valueName(digit)} · band ${band} · ${where}`) +
        `<p style="margin-top:10px">After the band rule, ${digit + 1} has one cell left in ${list(rows)} of band ${band}:
        ${list(placed)}. One lookup finds this: <code>SINGLE_ROWS</code>, indexed by the triads kept and the boxes down to one
        column, gives <code>newSingleRows = ${binary(b, 3)}</code>. The cell${placed.length > 1 ? 's are' : ' is'} taken from the
        other eight values’ masks${removed.length ? ` (${removed.length} candidate${removed.length > 1 ? 's' : ''})` : ''},
        and marked solved in <code>unsolved[${band}]</code>.</p>
        <div class="detail">${strip(maskName(digit, band), mask(i, digit, band), { mark: a })}
        ${strip(`unsolved[${band}]`, unsolvedMask(i, band), { before: unsolvedMask(i - 1, band), tint: false })}</div>`;
    } else if (kind === KIND.NAKED_SINGLE) {
      const bit = cell % 27, value = digit + 1;
      html = heading(kind, `${cellName(cell)} = ${value} · ${where}`) +
        `<p style="margin-top:10px">The rules have nothing more to remove, so <code>propagate</code> counts how many values
        each cell of band ${band} admits, all 27 cells at once. It adds the nine masks into three bit counters: a cell’s bit is in
        <code>once</code> if at least one value can go there, in <code>twice</code> if two can, in <code>thrice</code> if three can.
        ${cellName(cell)} (bit ${bit}, outlined) is in <code>once</code> but not <code>twice</code>: one candidate, ${value}.
        <code>clearPeers</code> places it, removing ${value} from its row, box and column${removed.length ? ` (${removed.length} candidate${removed.length > 1 ? 's' : ''})` : ''}.</p>
        <div class="detail">${strip('once', a, { mark: 1 << bit, tint: false })}${strip('twice', b, { mark: 1 << bit, tint: false })}${strip('thrice', c, { mark: 1 << bit, tint: false })}</div>`;
    } else if (kind === KIND.GUESS) {
      const value = digit + 1, choice = E(i, F.choice), other = E(i, F.other) + 1, count = E(i, F.count), score = E(i, F.score);
      const pairs = popcount(a) + popcount(b) + popcount(c);
      if (count === 2 && choice === 0) {
        const index = E(i, F.d) === 0xffffffff ? -1 : E(i, F.d), rows = [];
        if (index >= 0)
        for (let cc = 0; cc < 81; cc++) { const sc = R.scores[index * 81 + cc]; if (sc !== 255) rows.push({ cc, sc }); }
        rows.sort((x, y) => y.sc - x.sc || x.cc - y.cc);
        const ties = rows.filter(x => x.sc === score).length;
        html = heading(kind, `${cellName(cell)} = ${value} · ${where}`) +
          `<p style="margin-top:10px">Nothing more follows without guessing. ${plural(pairs, 'cell')} ${pairs === 1 ? 'has' : 'have'} exactly two
          candidates (<code>pairs</code>, marked on the grid with their scores). <code>chooseGuessCell</code> takes the one
          with the most unsolved cells among its 20 peers, its <code>peerScore</code>: ${cellName(cell)}, with ${score}${ties > 1 ? `, the first in board order of ${ties} tied` : ''}.
          The state is copied one level down the stack and ${value} is placed there; ${other} waits in case ${value} fails.</p>
          <div class="detail"><table class="scores"><tr><th>cell</th><th>candidates</th><th>peerScore</th></tr>
          ${rows.slice(0, 8).map(x => `<tr class="${x.cc === cell ? 'win' : ''}"><td>${cellName(x.cc)}</td><td>${[0, 1, 2, 3, 4, 5, 6, 7, 8].filter(d => has(i - 1, d, x.cc)).map(d => d + 1).join(' or ')}</td><td>${x.sc}${x.cc === cell ? ' · chosen' : ''}</td></tr>`).join('')}
          ${rows.length > 8 ? `<tr><td colspan="3" class="note">and ${rows.length - 8} more</td></tr>` : ''}</table></div>`;
      } else if (count === 2) {
        html = heading(OTHER_VALUE, `${cellName(cell)} = ${value} · ${where}`) +
          `<p style="margin-top:10px">${other} in ${cellName(cell)} led to a contradiction, so ${value} is the only value left
          for it. The search places ${value} in the parent’s own copy of the state, which is no longer needed, instead of copying
          it again.</p>`;
      } else {
        html = heading(kind, `${cellName(cell)} = ${value} · ${where}`) +
          `<p style="margin-top:10px">${choice === 0
            ? `No cell has exactly two candidates, so <code>fewestCandidatesCell</code> picks a cell with the fewest, the most unsolved peers breaking ties: ${cellName(cell)}, with ${count}. Each candidate is tried in turn, on its own copy of the state; ${value} first.`
            : `The previous value in ${cellName(cell)} failed, so the next of its ${count} candidates, ${value}, is tried.`}
          The solver counts such a cell as ${count - 1} guesses, one per either-or decision. This is rare: about 1% of guesses on the hardest puzzles.</p>`;
      }
    } else if (kind === KIND.BACKTRACK) {
      const node = i + 1 < R.n ? R.nodes.get(E(i + 1, F.node)) : null;
      html = heading(kind, where) +
        `<p style="margin-top:10px">Back to the state before the guess${node ? ` in ${cellName(node.cell)}` : ''}, ${plural(depth, 'level')} deep.
        Nothing has to be undone: each guess worked on a copy, one level down the stack, and the state here is as it was.</p>`;
    } else if (kind === KIND.CONTRADICTION) {
      const why = E(i, F.choice);
      if (why === 1) {
        const bit = cell % 27;
        html = heading(kind, `${cellName(cell)} · ${where}`) +
          `<p style="margin-top:10px">Counting band ${band}, ${cellName(cell)} is in no value’s mask: <code>once</code> is not
          all ones. Nothing can go there, so this branch is dead.</p>
          <div class="detail">${strip('once', a, { mark: 1 << bit, tint: false })}</div>`;
      } else if (why === 2) {
        html = heading(kind, `${cellName(cell)} · ${where}`) +
          `<p style="margin-top:10px">${cellName(cell)} was a naked single, but a single placed just before it in band ${band}
          took its only value. <code>nextValueIn</code> finds none: a contradiction.</p>`;
      } else {
        html = heading(kind, where) + '<p style="margin-top:10px">Two clues repeat a value in a row, column or box.</p>';
      }
    } else if (kind === KIND.SOLVED) {
      const dead = [...Array(R.n).keys()].filter(k => E(k, F.kind) === KIND.CONTRADICTION).length;
      html = heading(kind, where) +
        `<p style="margin-top:10px">Every cell has exactly one value, and the rules have run to the end, so each value is in
        every row, column and box: a valid grid. <code>record</code> writes it out, reading each value’s cells from its masks.</p>
        <p>${plural(R.guesses, 'guess')} (the solver’s own count), ${plural(dead, 'dead end')} and ${R.n.toLocaleString()} steps, which the solver
        itself gets through in ${fmt(R.timing.us)} µs.</p>`;
    }
    panel.innerHTML = html;
  }

  function go(i) {
    at = i;
    drawGrid(i);
    drawPanel(i);
    drawMemory(i);
    drawTree(i);
    playhead.style.left = `${(i + .5) / R.n * 100}%`;
    $('count').textContent = `step ${(i + 1).toLocaleString()} of ${R.n.toLocaleString()}`;
    setCaption(`A replay, slowed down: the solver’s ${R.n.toLocaleString()} steps on this puzzle take it ` +
      `<em>${fmt(R.timing.us)} µs</em> in this browser. Small digits are the candidates still possible; grey digits are placed by ` +
      `the rules, italic ones by guesses${R.truncated ? '. <em>The recording stops early</em>: it holds at most 25,000 steps' : ''}.`);
  }

  buttons.generate.click();
})();
