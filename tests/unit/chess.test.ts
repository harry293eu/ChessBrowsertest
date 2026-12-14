import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	chessComClockSide,
	chessComSquare,
	fenFromSquares,
	formatEvaluation,
	isValidFen,
	moveToSquares,
	normalizeFen,
	parseUciInfo,
} from '../../src/browser/chess.ts';

describe('Chess analyzer helpers', () => {
	test('builds a valid FEN from Chess.com-style square data', () => {
		const fen = fenFromSquares(
			[
				{ square: 'e1', piece: 'K' },
				{ square: 'e8', piece: 'k' },
				{ square: 'd2', piece: 'P' },
				{ square: 'd7', piece: 'p' },
			],
			{ orientation: 'white', side: 'w' }
		);
		assert.equal(fen, '4k3/3p4/8/8/8/8/3P4/4K3 w - - 0 1');
	});

	test('validates and normalizes FEN input', () => {
		assert.equal(
			normalizeFen('8/8/8/8/8/8/4K3/7k w - -'),
			'8/8/8/8/8/8/4K3/7k w - - 0 1'
		);
		assert.equal(normalizeFen('not a fen'), null);
		assert.equal(isValidFen('8/8/8/8/8/8/4K3/7k w - - 0 1'), true);
	});

	test('parses centipawn and mate principal variations', () => {
		assert.deepEqual(
			parseUciInfo(
				'info depth 12 multipv 2 score cp -143 nodes 123 pv e7e5 g1f3'
			),
			{
				multipv: 2,
				depth: 12,
				score: -143,
				mate: null,
				pv: ['e7e5', 'g1f3'],
			}
		);
		assert.equal(
			formatEvaluation({
				multipv: 1,
				depth: 10,
				score: null,
				mate: 3,
				pv: ['e2e4'],
			}),
			'M3'
		);
	});

	test('converts UCI moves into board squares', () => {
		assert.deepEqual(moveToSquares('e2e4'), ['e2', 'e4']);
		assert.equal(moveToSquares('not-a-move'), null);
	});

	test('converts Chess.com square classes into algebraic squares', () => {
		assert.equal(chessComSquare('square-54'), 'e4');
		assert.equal(chessComSquare('square-18'), 'a8');
		assert.equal(chessComSquare('square-99'), null);
	});

	test('detects the side to move from the active Chess.com clock', () => {
		assert.equal(chessComClockSide(true, 'white'), 'w');
		assert.equal(chessComClockSide(false, 'white'), 'b');
		assert.equal(chessComClockSide(true, 'black'), 'b');
		assert.equal(chessComClockSide(false, 'black'), 'w');
	});
});
