// records every step FastBandSolver takes on one puzzle, for the web page's replay (make wasm builds
// build/web/fastbandtrace.wasm). Same approach as paper/figs/dump.cpp: it walks search, propagate, update and
// updateBand line for line, in the header's order, calling the real place, clearPeers, stackRule, chooseGuessCell,
// fewestCandidatesCell, nextValueIn and peerScore, and checks itself against the real solver:
//   - after each traced updateBand, the state must equal the real updateBand<B> run on a copy
//   - at the end, the solution, the number found and the guesses must equal the real solve's
// mismatches() counts the differences; the page refuses to show a trace with any. No stdio here: the module must
// stay free of imports
#include <array>
#include <bit>
#include <cstdint>
#include <cstring>
#define private public
#include "../fastbandsolver.hpp"
#undef private

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

using FB = FastBandSolver;
using State = FB::State;
using Mask = uint32_t;

// one step of the replay. Every field is a uint32 so that the page reads the buffer as a Uint32Array
enum Kind : uint32_t {
	LOAD,           // the clues are placed (load)
	BAND_RULE,      // the band rule removed candidates of digit from band. a = mask before, b = boxCandidates, c = kept
	STACK_RULE,     // the stack rule removed candidates of digit. a = column candidates, 9 bits per stack (bands x
	                // columns), b = what PERMUTATION_UNION kept, same packing; band = the band being checked
	ROW_SINGLE,     // row singles of digit in band. a = placed cells (band bits), b = newSingleRows
	NAKED_SINGLE,   // cell has one candidate, digit, placed by clearPeers. a, b, c = once, twice, thrice of its band
	GUESS,          // digit placed in cell as a guess. choice = 0 for the first try, 1, 2, ... for later ones; other =
	                // the second digit of a two-candidate cell; count = the cell's candidates; score = its peerScore;
	                // a, b, c = pairs[0..2] (fallback: 0); d = index into the scores buffer
	BACKTRACK,      // the search is back at the state it guessed from, to try the next digit
	CONTRADICTION,  // choice = why: 0 no arrangement for digit in band (a = mask before, b = boxCandidates),
	                // 1 a cell with no candidates (a, b, c = once, twice, thrice), 2 a naked single's digit already
	                // taken by an earlier single in the band
	SOLVED,
};

struct Event {
	uint32_t kind, digit, band, cell, depth, node, parent, choice, other, count, score;
	uint32_t a, b, c, d;
	uint32_t masks[27];    // valueToBand after the step, [digit * 3 + band]
	uint32_t unsolved[3];
};

constexpr int MAX_EVENTS = 25000, MAX_GUESSES = 4000;
static Event events[MAX_EVENTS];
static uint8_t scores[MAX_GUESSES][81];  // per guess: peerScore of every two-candidate cell, 255 elsewhere
static int eventCount, guessCount, nodeCount, mismatchCount;
static bool full;

static FB fb;    // its stack holds the traced states
static FB real;  // the untouched solver, for the checks
static int limit, found;
static long long guesses;
static int solution[9][9];

static int cellOf(int band, Mask cellBitMask) { int bit = std::countr_zero(cellBitMask); return band * 27 + bit; }

static Event *emit(Kind kind, State const &state, int depth, int node) {
	if (eventCount == MAX_EVENTS) { full = true; return nullptr; }
	Event &e = events[eventCount++];
	std::memset(&e, 0, sizeof e);
	e.kind = kind;
	e.depth = depth;
	e.node = node;
	e.cell = 81;
	for (int digit = 0; digit < 9; digit++)
		for (int band = 0; band < 3; band++) e.masks[digit * 3 + band] = state.valueToBand[digit][band];
	for (int band = 0; band < 3; band++) e.unsolved[band] = state.unsolved[band];
	return &e;
}

// updateBand<B>, step by step in its own order: band rule, stack rule, row singles
template <int B> static bool tracedUpdateBand(State &state, int digit, int depth, int node) {
	State copy = state;
	bool realResult = fb.updateBand<B>(copy, digit);

	Mask bandCells = state.valueToBand[digit][B];
	Mask lastChecked = state.checked[digit][B];
	Mask before = bandCells;

	int boxCandidates = FB::BOXES_OF_ROW[bandCells & 0b111'111'111]
	                  | FB::BOXES_OF_ROW[(bandCells >> 9) & 0b111'111'111] << 3
	                  | FB::BOXES_OF_ROW[bandCells >> 18] << 6;
	bandCells &= FB::POSSIBLE_CELLS[boxCandidates];
	if (!bandCells) {
		if (realResult) mismatchCount++;
		if (Event *e = emit(CONTRADICTION, state, depth, node)) { e->choice = 0; e->digit = digit; e->band = B; e->a = before; e->b = boxCandidates; }
		return false;
	}
	state.valueToBand[digit][B] = state.checked[digit][B] = bandCells;
	if (bandCells != before)
		if (Event *e = emit(BAND_RULE, state, depth, node)) { e->digit = digit; e->band = B; e->a = before; e->b = boxCandidates; e->c = FB::PERMUTATION_UNION[boxCandidates]; }

	Mask columns = FB::bandColumns(bandCells);
	if (columns != FB::bandColumns(lastChecked)) {
		Mask *digitBands = state.valueToBand[digit];
		Mask beforeBands[3] = {digitBands[0], digitBands[1], digitBands[2]};
		// the tables stackRule builds, packed 9 bits per stack, for the page to draw
		Mask columns0 = FB::bandColumns(digitBands[0]), columns1 = FB::bandColumns(digitBands[1]), columns2 = FB::bandColumns(digitBands[2]);
		Mask tables = 0, kepts = 0;
		for (int shift = 0; shift < 9; shift += 3) {
			Mask columnCandidates = (columns0 >> shift & 0b111) | (columns1 >> shift & 0b111) << 3 | (columns2 >> shift & 0b111) << 6;
			tables |= columnCandidates << (shift * 3);
			kepts |= Mask(FB::PERMUTATION_UNION[columnCandidates]) << (shift * 3);
		}
		fb.stackRule(state, digit);
		if (digitBands[0] != beforeBands[0] || digitBands[1] != beforeBands[1] || digitBands[2] != beforeBands[2])
			if (Event *e = emit(STACK_RULE, state, depth, node)) { e->digit = digit; e->band = B; e->a = tables; e->b = kepts; }
	}

	unsigned singleRows = FB::SINGLE_ROWS[FB::PERMUTATION_UNION[boxCandidates] | FB::ONE_COLUMN_BOXES[columns] << 9];
	unsigned openRowsInBand = (state.openRows[digit] >> (B * 3)) & 0b111;
	unsigned newSingleRows = singleRows & openRowsInBand;
	if (newSingleRows) {
		Mask placedCells = bandCells & FB::ROWS_CELLS[newSingleRows];
		Mask digitMaskNow = state.valueToBand[digit][B];
		for (int other = 0; other < 9; other++) state.valueToBand[other][B] &= ~placedCells;
		state.valueToBand[digit][B] = digitMaskNow;
		state.unsolved[B] &= ~placedCells;
		state.openRows[digit] &= ~(newSingleRows << (B * 3));
		if (Event *e = emit(ROW_SINGLE, state, depth, node)) { e->digit = digit; e->band = B; e->a = placedCells; e->b = newSingleRows; e->cell = cellOf(B, placedCells & -placedCells); }
	}

	if (!realResult || std::memcmp(&state, &copy, sizeof(State)) != 0) mismatchCount++;
	return true;
}

static bool tracedUpdate(State &state, int depth, int node) {
	bool ranAnyCheck = true;
	while (ranAnyCheck) {
		ranAnyCheck = false;
		for (int digit = 0; digit < 9; digit++) {
			if (state.valueToBand[digit][0] != state.checked[digit][0]) {
				if (!tracedUpdateBand<0>(state, digit, depth, node)) return false;
				ranAnyCheck = true;
			}
			if (state.valueToBand[digit][1] != state.checked[digit][1]) {
				if (!tracedUpdateBand<1>(state, digit, depth, node)) return false;
				ranAnyCheck = true;
			}
			if (state.valueToBand[digit][2] != state.checked[digit][2]) {
				if (!tracedUpdateBand<2>(state, digit, depth, node)) return false;
				ranAnyCheck = true;
			}
		}
	}
	return true;
}

static FB::Progress tracedPropagate(State &state, Mask pairs[3], int depth, int node) {
	while (true) {
		if (!tracedUpdate(state, depth, node)) return FB::Progress::Contradiction;
		bool placed = false;
		Mask multiple = 0;
		for (int band = 0; band < 3; band++) {
			Mask once = 0, twice = 0, thrice = 0;
			for (int digit = 0; digit < 9; digit++) {
				Mask bandCells = state.valueToBand[digit][band];
				thrice |= twice & bandCells;
				twice |= once & bandCells;
				once |= bandCells;
			}
			if (once != FB::ALL_CELLS) {
				Mask empty = FB::ALL_CELLS & ~once;
				if (Event *e = emit(CONTRADICTION, state, depth, node)) { e->choice = 1; e->band = band; e->cell = cellOf(band, empty & -empty); e->a = once; e->b = twice; e->c = thrice; }
				return FB::Progress::Contradiction;
			}
			pairs[band] = twice & ~thrice;
			multiple |= twice;
			for (Mask singles = once & ~twice & state.unsolved[band]; singles; singles &= singles - 1) {
				Mask cellBitMask = singles & -singles;
				int digit = FB::nextValueIn(state, band, cellBitMask, 0);
				if (digit == 9) {
					if (Event *e = emit(CONTRADICTION, state, depth, node)) { e->choice = 2; e->band = band; e->cell = cellOf(band, cellBitMask); }
					return FB::Progress::Contradiction;
				}
				FB::clearPeers(state, digit, band, cellBitMask);
				placed = true;
				if (Event *e = emit(NAKED_SINGLE, state, depth, node)) { e->digit = digit; e->band = band; e->cell = cellOf(band, cellBitMask); e->a = once; e->b = twice; e->c = thrice; }
			}
		}
		if (!placed) return multiple ? FB::Progress::Open : FB::Progress::Solved;
	}
}

// the scores chooseGuessCell compared, for the page to show
static int recordScores(State const &state, Mask const pairs[3]) {
	if (guessCount == MAX_GUESSES) return -1;
	std::memset(scores[guessCount], 255, 81);
	for (int band = 0; band < 3; band++)
		for (Mask p = pairs[band]; p; p &= p - 1) scores[guessCount][cellOf(band, p & -p)] = FB::peerScore(state, band, std::countr_zero(p));
	return guessCount++;
}

static void guessEvent(State const &state, int depth, int node, int parent, FB::GuessCell const &guess, int digit, int choice, int other, Mask const pairs[3], int scoreIndex) {
	if (Event *e = emit(GUESS, state, depth, node)) {
		e->parent = parent;
		e->digit = digit;
		e->band = guess.band;
		e->cell = cellOf(guess.band, guess.cellBitMask);
		e->choice = choice;
		e->other = other;
		e->count = guess.candidates;
		e->score = FB::peerScore(state, guess.band, std::countr_zero(guess.cellBitMask));
		if (pairs) { e->a = pairs[0]; e->b = pairs[1]; e->c = pairs[2]; }
		e->d = scoreIndex < 0 ? 0xffffffff : scoreIndex;
	}
}

// search, line for line. depth = guesses on the path (the tree's depth, not the stack slot: the second choice of a
// two-candidate cell reuses its parent's slot); node = this position's node in the tree
static void tracedSearch(State *state, int depth, int node) {
	Mask pairs[3];
	FB::Progress progress = tracedPropagate(*state, pairs, depth, node);
	if (progress == FB::Progress::Contradiction) return;
	if (progress == FB::Progress::Solved) {
		if (found == 0) FB::writeSolution(*state, solution);
		found++;
		emit(SOLVED, *state, depth, node);
		return;
	}

	FB::GuessCell guess = FB::chooseGuessCell(*state, pairs);
	if (guess.band >= 0) {
		int first = FB::nextValueIn(*state, guess.band, guess.cellBitMask, 0);
		int second = FB::nextValueIn(*state, guess.band, guess.cellBitMask, first + 1);
		guesses++;
		int scoreIndex = recordScores(*state, pairs);
		State *child = state + 1;
		std::memcpy(child, state, sizeof(State));
		FB::place(*child, first, guess.band, guess.cellBitMask);
		int firstNode = ++nodeCount;
		guessEvent(*child, depth + 1, firstNode, node, guess, first, 0, second, pairs, scoreIndex);
		tracedSearch(child, depth + 1, firstNode);
		if (found >= limit) return;
		emit(BACKTRACK, *state, depth, node);
		FB::place(*state, second, guess.band, guess.cellBitMask);
		int secondNode = ++nodeCount;
		guessEvent(*state, depth + 1, secondNode, node, guess, second, 1, first, pairs, scoreIndex);
		tracedSearch(state, depth + 1, secondNode);
		return;
	}

	guess = FB::fewestCandidatesCell(*state);
	guesses += guess.candidates - 1;
	int choice = 0;
	for (int digit = FB::nextValueIn(*state, guess.band, guess.cellBitMask, 0); digit < 9 && found < limit;
	     digit = FB::nextValueIn(*state, guess.band, guess.cellBitMask, digit + 1)) {
		if (choice > 0) emit(BACKTRACK, *state, depth, node);
		State *child = state + 1;
		std::memcpy(child, state, sizeof(State));
		FB::place(*child, digit, guess.band, guess.cellBitMask);
		int childNode = ++nodeCount;
		guessEvent(*child, depth + 1, childNode, node, guess, digit, choice++, 9, nullptr, -1);
		tracedSearch(child, depth + 1, childNode);
	}
}

static int input[9][9];
EXPORT(input) int *inputBuffer() { return &input[0][0]; }
EXPORT(events) Event *eventsBuffer() { return events; }
EXPORT(eventWords) int eventWords() { return sizeof(Event) / 4; }
EXPORT(scores) uint8_t *scoresBuffer() { return &scores[0][0]; }
EXPORT(truncated) int truncated() { return full || guessCount == MAX_GUESSES; }
EXPORT(mismatches) int mismatches() { return mismatchCount; }
EXPORT(guesses) int tracedGuesses() { return int(guesses); }
EXPORT(found) int tracedFound() { return found; }

// traces a solve of input with the given solution limit (1: as solve does). Returns the number of events
EXPORT(trace) int trace(int solutionLimit) {
	eventCount = guessCount = nodeCount = mismatchCount = 0;
	full = false;
	limit = solutionLimit;
	found = 0;
	guesses = 0;
	State *root = &fb.stack[0];
	if (fb.load(*root, input)) {
		emit(LOAD, *root, 0, 0);
		tracedSearch(root, 0, 0);
	} else {
		if (Event *e = emit(CONTRADICTION, *root, 0, 0)) e->choice = 3;  // 3: two clues clash (load failed)
	}

	// the checks against the untouched solver. Its guesses are those of the last call, the one with this limit
	int realSolution[9][9] = {};
	int realFound;
	if (limit == 1) {
		realFound = real.solve(input, realSolution);
	} else {
		real.solve(input, realSolution);
		realFound = real.countSolutions(input, limit);
	}
	if (realFound != found) mismatchCount++;
	if (real.guesses != guesses) mismatchCount++;
	if (found && std::memcmp(realSolution, solution, sizeof solution) != 0) mismatchCount++;
	return eventCount;
}
