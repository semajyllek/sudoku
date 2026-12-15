// fastbandsolver compiled to WebAssembly for the browser page (make wasm). the page passes grids through
// the two 81-cell buffers below, row by row, 0 for an empty cell
#include "../fastbandsolver.hpp"

static FastBandSolver solver;  // global: it holds the search stack, too big for the wasm stack
static int input[9][9], output[9][9];

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

EXPORT(input) int *inputBuffer() { return &input[0][0]; }
EXPORT(output) int *outputBuffer() { return &output[0][0]; }

// 1 and the solution in output, or 0 if the puzzle has no solution
EXPORT(solve) int solve() { return solver.solve(input, output); }

// number of solutions, stopping at limit
EXPORT(count) int count(int limit) { return solver.countSolutions(input, limit); }

// guesses made by the last solve or count
EXPORT(guesses) int guesses() { return int(solver.guesses); }

// solves the input `times` times, for timing from javascript (the browser clock is too coarse for one solve)
EXPORT(bench) int bench(int times) {
	int solved = 0;
	for (int i = 0; i < times; i++) solved += solver.solve(input, output);
	return solved;
}
