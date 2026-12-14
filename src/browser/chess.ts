export type ChessSide = 'w' | 'b';
export type ChessOrientation = 'white' | 'black';

export interface ChessSquare {
	square: string;
	piece: string;
}

export interface ChessPositionOptions {
	orientation: ChessOrientation;
	side: ChessSide;
	castling?: string;
	enPassant?: string;
	halfmove?: number;
	fullmove?: number;
}

export interface EngineVariation {
	multipv: number;
	depth: number;
	score: number | null;
	mate: number | null;
	pv: string[];
}

const pieces = new Set(['p', 'n', 'b', 'r', 'q', 'k']);

export function isValidFen(value: string): boolean {
	const fields = value.trim().split(/\s+/);
	if (fields.length !== 6) return false;
	const rows = fields[0].split('/');
	if (rows.length !== 8) return false;
	if (
		rows.some((row) => {
			let count = 0;
			for (const char of row) {
				if (/^[1-8]$/.test(char)) count += Number(char);
				else if (/^[prnbqkPRNBQK]$/.test(char)) count++;
				else return true;
			}
			return count !== 8;
		})
	) {
		return false;
	}
	if (!['w', 'b'].includes(fields[1])) return false;
	if (!/^(-|K?Q?k?q?)$/.test(fields[2])) return false;
	if (!/^(-|[a-h][36])$/.test(fields[3])) return false;
	if (!/^\d+$/.test(fields[4]) || !/^[1-9]\d*$/.test(fields[5])) return false;
	return true;
}

export function normalizeFen(value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	const fields = trimmed.split(/\s+/);
	if (fields.length === 4)
		return isValidFen(`${trimmed} 0 1`) ? `${trimmed} 0 1` : null;
	return isValidFen(trimmed) ? trimmed : null;
}

export function fenFromSquares(
	squares: ChessSquare[],
	options: ChessPositionOptions
): string | null {
	const board = new Map<string, string>();
	for (const item of squares) {
		if (!/^[a-h][1-8]$/.test(item.square)) continue;
		const piece = item.piece.length === 1 ? item.piece : item.piece[1];
		if (!piece || !pieces.has(piece.toLowerCase())) continue;
		const color = item.piece[0]?.toLowerCase();
		board.set(
			item.square,
			color === 'w'
				? piece.toUpperCase()
				: color === 'b'
					? piece.toLowerCase()
					: piece
		);
	}
	if (board.size < 2) return null;

	const rows: string[] = [];
	for (let rank = 8; rank >= 1; rank--) {
		let empty = 0;
		let row = '';
		for (let file = 1; file <= 8; file++) {
			const square = `${'abcdefgh'[file - 1]}${rank}`;
			const piece = board.get(square);
			if (!piece) {
				empty++;
				continue;
			}
			if (empty) {
				row += empty;
				empty = 0;
			}
			row += piece;
		}
		if (empty) row += empty;
		rows.push(row);
	}

	const fen = [
		rows.join('/'),
		options.side,
		options.castling ?? '-',
		options.enPassant ?? '-',
		String(Math.max(0, options.halfmove ?? 0)),
		String(Math.max(1, options.fullmove ?? 1)),
	].join(' ');
	return isValidFen(fen) ? fen : null;
}

export function parseUciInfo(line: string): EngineVariation | null {
	const depth = /^info\b.*\bdepth\s+(\d+)/.exec(line)?.[1];
	const multipv = /^info\b.*\bmultipv\s+(\d+)/.exec(line)?.[1] ?? '1';
	const pv = /\bpv\s+(.+)$/.exec(line)?.[1].trim().split(/\s+/) ?? [];
	if (!depth || !pv.length) return null;
	const score = /\bscore\s+cp\s+(-?\d+)/.exec(line);
	const mate = /\bscore\s+mate\s+(-?\d+)/.exec(line);
	return {
		multipv: Number(multipv),
		depth: Number(depth),
		score: score ? Number(score[1]) : null,
		mate: mate ? Number(mate[1]) : null,
		pv,
	};
}

export function formatEvaluation(
	variation: EngineVariation | undefined
): string {
	if (!variation) return 'Waiting';
	if (variation.mate !== null)
		return `M${Math.abs(variation.mate)}${variation.mate < 0 ? ' (black)' : ''}`;
	if (variation.score === null) return 'Waiting';
	return `${variation.score >= 0 ? '+' : ''}${(variation.score / 100).toFixed(2)}`;
}

export function evaluationForWhite(
	variation: EngineVariation | undefined,
	side: ChessSide
): number {
	if (!variation) return 0;
	if (variation.mate !== null) {
		const whiteMate = side === 'w' ? variation.mate : -variation.mate;
		return whiteMate >= 0 ? 100 : -100;
	}
	const score = variation.score ?? 0;
	return side === 'w' ? score : -score;
}

export function moveToSquares(move: string): [string, string] | null {
	if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(move)) return null;
	return [move.slice(0, 2), move.slice(2, 4)];
}

export function chessComSquare(value: string): string | null {
	const match = /^square-([1-8])([1-8])$/.exec(value);
	if (!match) return null;
	return `${'abcdefgh'[Number(match[1]) - 1]}${match[2]}`;
}

export function chessComClockSide(
	isBottomClock: boolean,
	orientation: ChessOrientation
): ChessSide {
	if (orientation === 'black') return isBottomClock ? 'b' : 'w';
	return isBottomClock ? 'w' : 'b';
}

export function isConfidentMove(
	variations: EngineVariation[],
	stableDepths: number,
	minimumDepth: number
): boolean {
	const [best, alternative] = variations;
	return Boolean(
		best &&
			alternative &&
			stableDepths >= 3 &&
			best.depth >= minimumDepth &&
			alternative.depth >= minimumDepth &&
			best.score !== null &&
			alternative.score !== null &&
			best.mate === null &&
			alternative.mate === null &&
			best.score - alternative.score >= 100 &&
			moveToSquares(best.pv[0])
	);
}

export function confidentPremove(
	variations: EngineVariation[],
	stableDepths: number,
	minimumDepth: number
): string | null {
	const lines = variations.slice(0, 3);
	const reply = lines[0]?.pv[1];
	if (
		stableDepths < 3 ||
		lines.length !== 3 ||
		!reply ||
		!moveToSquares(reply) ||
		lines.some((line) => line.depth < minimumDepth || line.pv[1] !== reply)
	)
		return null;
	return reply;
}
