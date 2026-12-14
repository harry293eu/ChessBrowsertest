import { route } from '../site.ts';
import {
	confidentPremove,
	evaluationForWhite,
	chessComClockSide,
	chessComSquare,
	fenFromSquares,
	formatEvaluation,
	isConfidentMove,
	moveToSquares,
	normalizeFen,
	parseUciInfo,
	type ChessOrientation,
	type ChessSide,
	type ChessSquare,
	type EngineVariation,
} from './chess.ts';

type ObserverRoot = Document | ShadowRoot;
type AutoMoveMode = 'off' | 'always' | 'confident';

interface DetectedBoard {
	board: HTMLElement;
	orientation: ChessOrientation;
	offsetX: number;
	offsetY: number;
	squares: ChessSquare[];
	side: ChessSide;
	castling: string;
	enPassant: string;
	halfmove: number;
	fullmove: number;
	fen: string;
	signature: string;
}

const variationColors = ['#79c267', '#e4b95f', '#79a9d8'];

function hasClassToken(element: Element, name: string): boolean {
	return (element.getAttribute('class') ?? '').split(/\s+/).includes(name);
}

function isBoardCandidate(element: Element): boolean {
	const tag = element.tagName.toLowerCase();
	return (
		tag === 'chess-board' ||
		tag === 'wc-chess-board' ||
		element.hasAttribute('data-board') ||
		element.hasAttribute('data-chessboard') ||
		hasClassToken(element, 'board')
	);
}

function isPieceElement(element: Element): boolean {
	return (
		hasClassToken(element, 'piece') ||
		element.hasAttribute('data-piece') ||
		element.hasAttribute('data-square')
	);
}

function rootsOf(document: Document): ObserverRoot[] {
	const roots: ObserverRoot[] = [document];
	const documents = [document];
	const seenDocuments = new Set<Document>(documents);
	const queue = [...document.querySelectorAll('*')];
	while (queue.length) {
		const element = queue.shift();
		if (!element) continue;
		if (element.shadowRoot) {
			roots.push(element.shadowRoot);
			queue.push(...element.shadowRoot.querySelectorAll('*'));
		}
		if (element.tagName === 'IFRAME') {
			try {
				const child = (element as HTMLIFrameElement).contentDocument;
				if (child && !seenDocuments.has(child)) {
					seenDocuments.add(child);
					documents.push(child);
					roots.push(child);
					queue.push(...child.querySelectorAll('*'));
				}
			} catch {
				// Cross-origin embedded documents are not inspectable.
			}
		}
	}
	return roots;
}

function elementsOf(document: Document): Element[] {
	return rootsOf(document).flatMap((root) =>
		Array.from(root.querySelectorAll('*'))
	);
}

function attrOf(elements: Element[], names: string[]): string | null {
	for (const element of elements) {
		for (const name of names) {
			const value = element.getAttribute(name)?.trim();
			if (value) return value;
		}
	}
	return null;
}

function sideFromText(value: string | null): ChessSide | null {
	if (!value) return null;
	if (/white.*to move|white.*turn/i.test(value)) return 'w';
	if (/black.*to move|black.*turn/i.test(value)) return 'b';
	return null;
}

function chessComTurn(
	elements: Element[],
	board: HTMLElement,
	orientation: ChessOrientation
): ChessSide | null {
	const boardRect = board.getBoundingClientRect();
	const boardCenterX = boardRect.left + boardRect.width / 2;
	const boardCenterY = boardRect.top + boardRect.height / 2;
	const activeClock = elements
		.filter(
			(element) =>
				element.ownerDocument === board.ownerDocument &&
				hasClassToken(element, 'clock-player-turn')
		)
		.sort((a, b) => {
			const rectA = a.getBoundingClientRect();
			const rectB = b.getBoundingClientRect();
			return (
				Math.hypot(
					rectA.left + rectA.width / 2 - boardCenterX,
					rectA.top + rectA.height / 2 - boardCenterY
				) -
				Math.hypot(
					rectB.left + rectB.width / 2 - boardCenterX,
					rectB.top + rectB.height / 2 - boardCenterY
				)
			);
		})[0];
	if (!activeClock) return null;

	let isBottomClock = false;
	let ancestor: Element | null = activeClock;
	while (ancestor) {
		if (hasClassToken(ancestor, 'clock-bottom')) {
			isBottomClock = true;
			break;
		}
		const parentElement: Element | null = ancestor.parentElement;
		if (parentElement) {
			ancestor = parentElement;
			continue;
		}
		const root = ancestor.getRootNode();
		ancestor =
			root.nodeType === 11 && 'host' in root
				? (root as ShadowRoot).host
				: null;
	}
	return chessComClockSide(isBottomClock, orientation);
}

function pieceCode(element: Element): string | null {
	const rawValue =
		element.getAttribute('data-piece') ??
		element.getAttribute('data-piece-type') ??
		element.className;
	const raw = typeof rawValue === 'string' ? rawValue : '';
	const normalized = raw.toLowerCase().replace(/[_-]/g, ' ');
	const short = /\b([wb])([prnbqk])\b/.exec(normalized);
	if (short) return `${short[1]}${short[2]}`.toUpperCase();
	const colorMatch = /\b(white|black)\b/.exec(normalized);
	const shortColor = /\b(w|b)\b/.exec(normalized)?.[1];
	const color =
		colorMatch?.[1] ??
		(shortColor === 'w' ? 'white' : shortColor === 'b' ? 'black' : null);
	const type = /\b(pawn|knight|bishop|rook|queen|king)\b/.exec(
		normalized
	)?.[1];
	if (!color || !type) return null;
	const piece = {
		pawn: 'P',
		knight: 'N',
		bishop: 'B',
		rook: 'R',
		queen: 'Q',
		king: 'K',
	}[type];
	return `${color === 'white' ? 'w' : 'b'}${piece}`.toUpperCase();
}

function squareOf(element: Element): string | null {
	const direct = element.getAttribute('data-square')?.trim().toLowerCase();
	if (/^[a-h][1-8]$/.test(direct ?? '')) return direct ?? null;
	const explicit =
		element.getAttribute('data-square-id') ??
		element.getAttribute('data-square-number');
	if (explicit && /^[1-8]{2}$/.test(explicit))
		return chessComSquare(`square-${explicit}`);
	const classes = (element.getAttribute('class') ?? '').split(/\s+/);
	return chessComSquare(
		classes.find((name) => /^square-\d{2}$/.test(name)) ?? ''
	);
}

function orientationOf(
	board: HTMLElement,
	elements: Element[]
): ChessOrientation {
	const values = [
		board.getAttribute('data-orientation'),
		board.getAttribute('data-board-orientation'),
		board.getAttribute('orientation'),
		attrOf(elements, ['data-player-color', 'data-color']),
	];
	if (values.some((value) => /^black$/i.test(value ?? ''))) return 'black';
	if (
		hasClassToken(board, 'flipped') ||
		board.getAttribute('aria-label')?.toLowerCase().includes('black')
	)
		return 'black';
	return 'white';
}

function belongsToBoard(board: HTMLElement, element: Element): boolean {
	if (board.contains(element)) return true;
	let root = element.getRootNode();
	while (root.nodeType === 11 && 'host' in root) {
		const shadow = root as ShadowRoot;
		if (shadow.host === board || board.contains(shadow.host)) return true;
		root = shadow.host.getRootNode();
	}
	return false;
}

function parseFenBoard(fen: string): Map<string, string> {
	const board = new Map<string, string>();
	const placement = fen.split(/\s+/)[0];
	let rank = 8;
	let file = 1;
	for (const char of placement) {
		if (char === '/') {
			rank--;
			file = 1;
			continue;
		}
		if (/^[1-8]$/.test(char)) {
			file += Number(char);
			continue;
		}
		board.set(`${'abcdefgh'[file - 1]}${rank}`, char);
		file++;
	}
	return board;
}

function inferredCastling(board: Map<string, string>): string {
	let rights = '';
	if (board.get('e1') === 'K') {
		if (board.get('h1') === 'R') rights += 'K';
		if (board.get('a1') === 'R') rights += 'Q';
	}
	if (board.get('e8') === 'k') {
		if (board.get('h8') === 'r') rights += 'k';
		if (board.get('a8') === 'r') rights += 'q';
	}
	return rights || '-';
}

function inferredEnPassant(
	previousFen: string | null,
	current: Map<string, string>
): string {
	if (!previousFen) return '-';
	const previous = parseFenBoard(previousFen);
	for (const [square, piece] of current) {
		const previousSquare = [...previous.entries()].find(
			([, value]) => value === piece && value.toLowerCase() === 'p'
		)?.[0];
		if (!previousSquare || previousSquare === square) continue;
		const fileDelta = Math.abs(
			'abcdefgh'.indexOf(previousSquare[0]) -
				'abcdefgh'.indexOf(square[0])
		);
		const rankDelta = Math.abs(
			Number(previousSquare[1]) - Number(square[1])
		);
		if (fileDelta === 0 && rankDelta === 2)
			return `${square[0]}${(Number(previousSquare[1]) + Number(square[1])) / 2}`;
	}
	return '-';
}

function moveCount(elements: Element[]): number {
	const plies = elements.flatMap((element) => {
		const value = element.getAttribute('data-ply');
		return value && /^\d+$/.test(value) ? [Number(value)] : [];
	});
	if (plies.length) return Math.max(...plies) + 1;
	const moves = elements.filter(
		(element) =>
			hasClassToken(element, 'white-move') ||
			hasClassToken(element, 'black-move') ||
			hasClassToken(element, 'node') ||
			element.hasAttribute('data-node')
	);
	const selected = moves.find(
		(element) =>
			hasClassToken(element, 'selected') ||
			element.getAttribute('aria-current') === 'true'
	);
	if (selected && hasClassToken(selected, 'white-move'))
		return moves.indexOf(selected) * 2 + 1;
	if (selected && hasClassToken(selected, 'black-move'))
		return moves.indexOf(selected) * 2 + 2;
	return moves.length;
}

function directFen(elements: Element[]): string | null {
	const value = attrOf(elements, ['data-fen', 'fen', 'data-position']);
	return normalizeFen(value ?? '');
}

function documentOffset(document: Document): [number, number] {
	let x = 0;
	let y = 0;
	let current = document;
	while (current.defaultView) {
		let frame: Element | null;
		try {
			frame = current.defaultView.frameElement;
		} catch {
			break;
		}
		if (!frame || frame.nodeType !== 1) break;
		const frameElement = frame as HTMLElement;
		const rect = frameElement.getBoundingClientRect();
		x += rect.left + frameElement.clientLeft;
		y += rect.top + frameElement.clientTop;
		current = frameElement.ownerDocument;
	}
	return [x, y];
}

function detectBoard(
	document: Document,
	previousFen: string | null
): DetectedBoard | null {
	const elements = elementsOf(document);
	const candidates = elements.filter(isBoardCandidate);
	const pieces = elements.filter(isPieceElement);
	const board = candidates
		.map((element) => {
			const associated = elements.filter((item) =>
				belongsToBoard(element as HTMLElement, item)
			);
			const rect = element.getBoundingClientRect();
			return {
				element: element as HTMLElement,
				rect,
				associated,
				fen: directFen(associated),
				score: pieces.filter((piece) =>
					belongsToBoard(element as HTMLElement, piece)
				).length,
			};
		})
		.filter(
			({ rect, score, fen }) =>
				rect.width >= 80 &&
				rect.height >= 80 &&
				Math.abs(rect.width - rect.height) <=
					Math.max(rect.width, rect.height) * 0.2 &&
				(score >= 2 || Boolean(fen))
		)
		.sort(
			(a, b) =>
				b.score - a.score ||
				b.rect.width * b.rect.height - a.rect.width * a.rect.height
		)[0];
	if (!board) return null;

	const { element: boardElement, associated } = board;
	const piecesInBoard = associated.filter(isPieceElement);
	const squares = piecesInBoard.flatMap((element) => {
		const piece = pieceCode(element);
		const square = squareOf(element);
		return piece && square ? [{ piece, square }] : [];
	});
	const orientation = orientationOf(boardElement, associated);
	const normalized = squares;
	const boardMap = new Map(
		normalized.map(({ square, piece }) => [square, piece])
	);
	const direct = board.fen;
	const [offsetX, offsetY] = documentOffset(boardElement.ownerDocument);
	if (direct) {
		const side = direct.split(/\s+/)[1] as ChessSide;
		const signature = direct.split(/\s+/)[0];
		const fields = direct.split(/\s+/);
		return {
			board: boardElement,
			orientation,
			offsetX,
			offsetY,
			squares: normalized,
			side,
			castling: fields[2],
			enPassant: fields[3],
			halfmove: Number(fields[4]),
			fullmove: Number(fields[5]),
			fen: direct,
			signature,
		};
	}

	const plyCount = moveCount(elements);
	const explicitSide = attrOf(elements, [
		'data-turn',
		'data-side-to-move',
		'data-active-color',
		'data-player-turn',
	])?.toLowerCase();
	const side =
		(explicitSide?.startsWith('w')
			? 'w'
			: explicitSide?.startsWith('b')
				? 'b'
				: null) ??
		chessComTurn(elements, boardElement, orientation) ??
		sideFromText(attrOf(elements, ['aria-label'])) ??
		(plyCount > 0 ? (plyCount % 2 === 0 ? 'w' : 'b') : null) ??
		(previousFen ? (previousFen.split(/\s+/)[1] === 'w' ? 'b' : 'w') : 'w');
	const fen = fenFromSquares(normalized, {
		orientation,
		side,
		castling: inferredCastling(boardMap),
		enPassant: inferredEnPassant(previousFen, boardMap),
		halfmove: 0,
		fullmove: plyCount ? Math.floor((plyCount + 1) / 2) : 1,
	});
	if (!fen) return null;
	return {
		board: boardElement,
		orientation,
		offsetX,
		offsetY,
		squares: normalized,
		side,
		castling: fen.split(/\s+/)[2],
		enPassant: fen.split(/\s+/)[3],
		halfmove: 0,
		fullmove: Number(fen.split(/\s+/)[5]),
		fen,
		signature: fen.split(/\s+/)[0],
	};
}

function squarePoint(
	square: string,
	rect: DOMRect,
	orientation: ChessOrientation
): [number, number] {
	const file = 'abcdefgh'.indexOf(square[0]);
	const rank = Number(square[1]);
	const x = orientation === 'white' ? file + 0.5 : 7 - file + 0.5;
	const y = orientation === 'white' ? 8 - rank + 0.5 : rank - 0.5;
	return [rect.left + (x * rect.width) / 8, rect.top + (y * rect.height) / 8];
}

export class ChessAnalyzer {
	private readonly panel: HTMLElement;
	private readonly toggle: HTMLButtonElement;
	private readonly status: HTMLElement;
	private readonly evaluation: HTMLElement;
	private readonly bestMove: HTMLElement;
	private readonly variations: HTMLElement;
	private readonly fenInput: HTMLInputElement;
	private readonly depth: HTMLSelectElement;
	private readonly autoMoveMode: HTMLSelectElement;
	private readonly premove: HTMLInputElement;
	private readonly bar: HTMLElement;
	private readonly arrowLayer: HTMLElement;
	private readonly observer: MutationObserver;
	private document: Document | null = null;
	private board: DetectedBoard | null = null;
	private worker: Worker | null = null;
	private ready = false;
	private enabled = false;
	private manual = false;
	private currentFen = '';
	private previousFen: string | null = null;
	private variationsMap = new Map<number, EngineVariation>();
	private analysisTimer = 0;
	private handshakeTimer = 0;
	private analysisWatchdog = 0;
	private recoveryTimer = 0;
	private recoveryAttempts = 0;
	private searchActive = false;
	private lastPrincipalDepth = 0;
	private stableBestMove = '';
	private stableBestDepths = 0;
	private stableReplyMove = '';
	private stableReplyDepths = 0;
	private autoActionFen = '';
	private pollTimer = 0;
	private observedRoots = new Set<ObserverRoot>();
	private open = false;

	constructor() {
		this.toggle = document.createElement('button');
		this.toggle.type = 'button';
		this.toggle.id = 'chess-analyzer-toggle';
		this.toggle.className = 'link-button';
		this.toggle.title = 'Chess.com Chess Analyzer';
		this.toggle.setAttribute('aria-label', 'Chess.com Chess Analyzer');
		this.toggle.setAttribute('aria-expanded', 'false');
		this.toggle.textContent = 'Analyzer';
		document.getElementById('omnibar-reload')?.after(this.toggle);

		this.panel = document.createElement('section');
		this.panel.id = 'chess-analyzer';
		this.panel.className = 'chess-analyzer';
		this.panel.hidden = true;
		this.panel.setAttribute('aria-label', 'Chess.com Chess Analyzer');
		this.panel.innerHTML = `
			<header class="chess-analyzer-header">
				<div>
					<strong>Chess Analyzer</strong>
					<span id="chess-analyzer-status">Waiting for board</span>
				</div>
				<button type="button" class="chess-analyzer-close" aria-label="Close analyzer">x</button>
			</header>
			<div class="chess-analyzer-content">
				<div class="chess-analyzer-score">
					<div class="chess-evaluation-bar" aria-label="Evaluation bar"><span></span></div>
					<div>
						<div id="chess-analyzer-evaluation" class="chess-analyzer-evaluation">Waiting</div>
						<div id="chess-analyzer-best" class="chess-analyzer-best">Best move: -</div>
					</div>
				</div>
				<div id="chess-analyzer-variations" class="chess-analyzer-variations"></div>
				<div class="chess-analyzer-controls">
					<label>Depth
						<select id="chess-analyzer-depth">
							<option value="8">8</option>
							<option value="12" selected>12</option>
							<option value="16">16</option>
							<option value="20">20</option>
							<option value="24">24</option>
						</select>
					</label>
					<button type="button" id="chess-analyzer-start">Start</button>
					<button type="button" id="chess-analyzer-stop">Stop</button>
					<button type="button" id="chess-analyzer-restart">Restart</button>
				</div>
				<div class="chess-analyzer-automation">
					<label class="chess-analyzer-auto-mode">Auto-move
						<select id="chess-analyzer-auto-mode">
							<option value="off">Off</option>
							<option value="always">Always</option>
							<option value="confident">Only when confident</option>
						</select>
					</label>
					<label><input id="chess-analyzer-premove" type="checkbox" disabled> Queue confident premove</label>
					<small>Confident mode needs 3 stable depths and a 1.00-pawn lead. Premoves always need all 3 lines to agree on your reply.</small>
				</div>
				<label class="chess-analyzer-fen-label" for="chess-analyzer-fen">FEN</label>
				<div class="chess-analyzer-fen-row">
					<input id="chess-analyzer-fen" type="text" spellcheck="false" autocomplete="off">
					<button type="button" id="chess-analyzer-copy">Copy</button>
				</div>
				<div class="chess-analyzer-fen-actions">
					<button type="button" id="chess-analyzer-analyze-fen">Analyze FEN</button>
					<button type="button" id="chess-analyzer-use-board">Use board</button>
				</div>
				<p class="chess-analyzer-disclaimer">For study and bot games. Do not use engine assistance in live games against human opponents.</p>
			</div>
		`;
		document.body.append(this.panel);

		this.status = this.panel.querySelector('#chess-analyzer-status')!;
		this.evaluation = this.panel.querySelector(
			'#chess-analyzer-evaluation'
		)!;
		this.bestMove = this.panel.querySelector('#chess-analyzer-best')!;
		this.variations = this.panel.querySelector(
			'#chess-analyzer-variations'
		)!;
		this.fenInput = this.panel.querySelector('#chess-analyzer-fen')!;
		this.depth = this.panel.querySelector('#chess-analyzer-depth')!;
		this.autoMoveMode = this.panel.querySelector(
			'#chess-analyzer-auto-mode'
		)!;
		this.premove = this.panel.querySelector('#chess-analyzer-premove')!;
		this.bar = this.panel.querySelector('.chess-evaluation-bar span')!;
		this.arrowLayer = document.createElement('div');
		this.arrowLayer.id = 'chess-analyzer-arrows';
		this.arrowLayer.setAttribute('aria-hidden', 'true');
		document.body.append(this.arrowLayer);

		this.observer = new MutationObserver(() => this.inspect());
		this.toggle.addEventListener('click', () => this.setOpen(!this.open));
		this.panel
			.querySelector('.chess-analyzer-close')
			?.addEventListener('click', () => this.setOpen(false));
		this.panel
			.querySelector('#chess-analyzer-start')
			?.addEventListener('click', () => this.start());
		this.panel
			.querySelector('#chess-analyzer-stop')
			?.addEventListener('click', () => this.stop());
		this.panel
			.querySelector('#chess-analyzer-restart')
			?.addEventListener('click', () => this.restartEngine());
		this.panel
			.querySelector('#chess-analyzer-copy')
			?.addEventListener('click', () => this.copyFen());
		this.panel
			.querySelector('#chess-analyzer-analyze-fen')
			?.addEventListener('click', () => this.analyzeManualFen());
		this.panel
			.querySelector('#chess-analyzer-use-board')
			?.addEventListener('click', () => {
				this.manual = false;
				this.inspect();
			});
		this.autoMoveMode.addEventListener('change', () => {
			this.premove.disabled = this.autoMoveMode.value === 'off';
		});
		this.depth.addEventListener('change', () => {
			if (this.enabled) this.runAnalysis();
		});
		this.makeDraggable();
		this.pollTimer = window.setInterval(() => this.inspect(), 350);
	}

	attach(document: Document | null): void {
		this.observer.disconnect();
		this.observedRoots.clear();
		this.document = document;
		window.clearTimeout(this.analysisTimer);
		window.clearTimeout(this.analysisWatchdog);
		if (this.searchActive) {
			try {
				this.worker?.postMessage('stop');
			} catch (error) {
				this.recoverEngine(
					`could not stop old position: ${this.errorText(error)}`
				);
			}
		}
		this.analysisTimer = 0;
		this.analysisWatchdog = 0;
		this.manual = false;
		this.currentFen = '';
		this.previousFen = null;
		this.board = null;
		this.autoActionFen = '';
		this.searchActive = false;
		this.variationsMap.clear();
		this.resetMoveStability();
		this.clearArrows();
		if (document) this.observe(document);
		this.inspect();
	}

	start(): void {
		this.enabled = true;
		window.clearTimeout(this.recoveryTimer);
		this.recoveryTimer = 0;
		this.ensureEngine();
		if (this.ready) this.runAnalysis();
	}

	stop(): void {
		this.enabled = false;
		window.clearTimeout(this.analysisTimer);
		window.clearTimeout(this.analysisWatchdog);
		this.searchActive = false;
		try {
			this.worker?.postMessage('stop');
		} catch (error) {
			this.recoverEngine(`stop failed: ${this.errorText(error)}`);
		}
		this.status.textContent = 'Stopped';
	}

	private restartEngine(): void {
		this.enabled = true;
		window.clearTimeout(this.recoveryTimer);
		window.clearTimeout(this.handshakeTimer);
		window.clearTimeout(this.analysisTimer);
		window.clearTimeout(this.analysisWatchdog);
		this.recoveryTimer = 0;
		this.handshakeTimer = 0;
		this.analysisTimer = 0;
		this.analysisWatchdog = 0;
		this.searchActive = false;
		this.ready = false;
		const worker = this.worker;
		this.worker = null;
		worker?.terminate();
		this.variationsMap.clear();
		this.resetMoveStability();
		this.status.textContent = 'Restarting Stockfish';
		this.ensureEngine();
	}

	private setOpen(open: boolean): void {
		this.open = open;
		this.panel.hidden = !open;
		this.toggle.setAttribute('aria-expanded', String(open));
		if (open) {
			this.start();
			this.inspect();
		} else {
			this.stop();
			this.clearArrows();
		}
	}

	private ensureEngine(): void {
		if (this.worker) return;
		this.status.textContent = 'Starting Stockfish';
		let worker: Worker;
		try {
			worker = new Worker(route('assets/stockfish/stockfish.js'));
		} catch (error) {
			this.status.textContent = `Engine failed: ${this.errorText(error)}`;
			this.scheduleEngineRecovery();
			return;
		}
		this.worker = worker;
		worker.addEventListener('message', (event) => {
			if (this.worker === worker)
				this.onEngineMessage(String(event.data));
		});
		worker.addEventListener('error', (event) => {
			this.recoverEngine(
				`worker error: ${event.message || 'unknown error'}`,
				worker
			);
		});
		worker.addEventListener('messageerror', () =>
			this.recoverEngine('invalid worker message', worker)
		);
		this.handshakeTimer = window.setTimeout(() => {
			if (this.worker === worker && !this.ready)
				this.recoverEngine('engine startup timed out', worker);
		}, 15000);
		try {
			worker.postMessage('uci');
		} catch (error) {
			this.recoverEngine(
				`engine startup failed: ${this.errorText(error)}`,
				worker
			);
		}
	}

	private onEngineMessage(line: string): void {
		if (line === 'uciok') {
			try {
				this.worker?.postMessage('setoption name MultiPV value 3');
				this.worker?.postMessage('setoption name Hash value 64');
				this.worker?.postMessage('isready');
			} catch (error) {
				this.recoverEngine(
					`engine setup failed: ${this.errorText(error)}`
				);
			}
			return;
		}
		if (line === 'readyok') {
			window.clearTimeout(this.handshakeTimer);
			this.handshakeTimer = 0;
			this.ready = true;
			this.recoveryAttempts = 0;
			this.status.textContent = 'Stockfish ready';
			if (this.enabled) this.runAnalysis();
			return;
		}
		if (line.startsWith('info ')) {
			if (!this.searchActive) return;
			const variation = parseUciInfo(line);
			if (variation) {
				this.variationsMap.set(variation.multipv, variation);
				this.updateMoveStability(variation);
				this.renderAnalysis();
			}
			return;
		}
		if (line.startsWith('bestmove ')) {
			if (!this.searchActive) return;
			window.clearTimeout(this.analysisWatchdog);
			this.analysisWatchdog = 0;
			this.searchActive = false;
			const move = line.split(/\s+/)[1];
			if (!move || move === '(none)') {
				this.status.textContent = 'No legal move in this position';
				return;
			}
			const variations = [...this.variationsMap.values()].sort(
				(a, b) => a.multipv - b.multipv
			);
			this.status.textContent = this.enabled
				? 'Analysis complete'
				: 'Stopped';
			this.renderAnalysis();
			if (this.enabled) this.tryAutoMove(variations, move);
		}
	}

	private runAnalysis(): void {
		if (!this.ready || !this.enabled) return;
		if (!this.currentFen) {
			this.status.textContent = 'Waiting for a board or valid FEN';
			return;
		}
		window.clearTimeout(this.analysisTimer);
		window.clearTimeout(this.analysisWatchdog);
		this.searchActive = false;
		try {
			this.worker?.postMessage('stop');
		} catch (error) {
			this.recoverEngine(
				`could not stop previous search: ${this.errorText(error)}`
			);
			return;
		}
		this.variationsMap.clear();
		this.resetMoveStability();
		this.status.textContent = 'Analyzing';
		const fen = this.currentFen;
		const depth = Number(this.depth.value);
		this.analysisTimer = window.setTimeout(() => {
			const worker = this.worker;
			if (!worker || !this.enabled) return;
			if (fen !== this.currentFen && !this.manual) {
				this.runAnalysis();
				return;
			}
			this.searchActive = true;
			try {
				worker.postMessage(`position fen ${fen}`);
				worker.postMessage(`go depth ${depth}`);
			} catch (error) {
				this.recoverEngine(
					`analysis failed: ${this.errorText(error)}`,
					worker
				);
				return;
			}
			this.analysisWatchdog = window.setTimeout(
				() => this.recoverEngine('analysis timed out', worker),
				Math.max(30000, Math.min(90000, depth * 3000))
			);
		}, 80);
	}

	private recoverEngine(
		reason: string,
		worker: Worker | null = this.worker
	): void {
		if (worker !== this.worker) return;
		window.clearTimeout(this.handshakeTimer);
		window.clearTimeout(this.analysisTimer);
		window.clearTimeout(this.analysisWatchdog);
		this.handshakeTimer = 0;
		this.analysisTimer = 0;
		this.analysisWatchdog = 0;
		this.searchActive = false;
		this.ready = false;
		this.worker = null;
		worker?.terminate();
		this.variationsMap.clear();
		this.renderAnalysis();
		this.status.textContent = `Stockfish stopped: ${reason}`;
		this.scheduleEngineRecovery();
	}

	private scheduleEngineRecovery(): void {
		if (!this.enabled || this.recoveryTimer) return;
		const delay = Math.min(
			8000,
			1000 * 2 ** Math.min(this.recoveryAttempts, 3)
		);
		this.recoveryAttempts++;
		this.status.textContent = `Restarting Stockfish in ${Math.ceil(delay / 1000)}s`;
		this.recoveryTimer = window.setTimeout(() => {
			this.recoveryTimer = 0;
			if (this.enabled) this.ensureEngine();
		}, delay);
	}

	private resetMoveStability(): void {
		this.lastPrincipalDepth = 0;
		this.stableBestMove = '';
		this.stableBestDepths = 0;
		this.stableReplyMove = '';
		this.stableReplyDepths = 0;
	}

	private updateMoveStability(variation: EngineVariation): void {
		if (
			variation.multipv !== 1 ||
			variation.depth <= this.lastPrincipalDepth
		)
			return;
		this.lastPrincipalDepth = variation.depth;
		const bestMove = variation.pv[0] ?? '';
		const replyMove = variation.pv[1] ?? '';
		if (bestMove && bestMove === this.stableBestMove) {
			this.stableBestDepths++;
		} else {
			this.stableBestMove = bestMove;
			this.stableBestDepths = bestMove ? 1 : 0;
		}
		if (replyMove && replyMove === this.stableReplyMove) {
			this.stableReplyDepths++;
		} else {
			this.stableReplyMove = replyMove;
			this.stableReplyDepths = replyMove ? 1 : 0;
		}
	}

	private tryAutoMove(
		variations: EngineVariation[],
		engineMove: string
	): void {
		const mode = this.autoMoveMode.value as AutoMoveMode;
		if (mode === 'off' || this.manual || !this.board) return;
		const best = variations[0];
		if (!best || best.pv[0] !== engineMove) return;
		const sideToMove = this.currentFen.split(/\s+/)[1] as ChessSide;
		const playerSide: ChessSide =
			this.board.orientation === 'white' ? 'w' : 'b';
		const depth = Number(this.depth.value);
		let move: string | null = null;
		let status = '';

		if (sideToMove === playerSide) {
			if (
				mode === 'confident' &&
				!isConfidentMove(variations, this.stableBestDepths, depth)
			) {
				this.status.textContent =
					'Auto-move skipped: confidence is too low';
				return;
			}
			move = engineMove;
			status = 'Auto-move sent; verify it on the board';
		} else {
			if (!this.premove.checked) return;
			move = confidentPremove(variations, this.stableReplyDepths, depth);
			if (!move) {
				this.status.textContent =
					'Premove skipped: principal lines disagree';
				return;
			}
			const replySource = move.slice(0, 2);
			const enPassant = this.currentFen.split(/\s+/)[3];
			const capturesReplySource = variations.slice(0, 3).some((line) => {
				const opponentMove = moveToSquares(line.pv[0] ?? '');
				if (!opponentMove) return false;
				if (opponentMove[1] === replySource) return true;
				const opponentPiece = this.board?.squares.find(
					(item) => item.square === opponentMove[0]
				)?.piece;
				return (
					opponentPiece?.[1]?.toLowerCase() === 'p' &&
					enPassant === opponentMove[1] &&
					opponentMove[0][0] !== opponentMove[1][0] &&
					`${opponentMove[1][0]}${opponentMove[0][1]}` === replySource
				);
			});
			if (capturesReplySource) {
				this.status.textContent =
					'Premove skipped: the reply piece may be captured';
				return;
			}
			status = 'Premove sent; verify it on the board';
		}

		if (this.autoActionFen === this.currentFen) return;
		if (move.length !== 4) {
			this.status.textContent =
				'Auto-move skipped: promotion needs a choice';
			return;
		}
		const squares = moveToSquares(move);
		if (!squares) {
			this.status.textContent = 'Auto-move skipped: invalid engine move';
			return;
		}
		const piece = this.board.squares.find(
			(item) => item.square === squares[0]
		)?.piece;
		if (piece?.[0]?.toLowerCase() !== playerSide) {
			this.status.textContent =
				'Auto-move skipped: source piece not found';
			return;
		}
		if (this.dispatchBoardMove(squares[0], squares[1])) {
			this.autoActionFen = this.currentFen;
			this.status.textContent = status;
		}
	}

	private dispatchBoardMove(from: string, to: string): boolean {
		if (!this.board) return false;
		const board = this.board.board;
		const document = board.ownerDocument;
		const view = document.defaultView;
		if (!view) {
			this.status.textContent = 'Auto-move unavailable in this frame';
			return false;
		}
		const rect = board.getBoundingClientRect();
		const start = squarePoint(from, rect, this.board.orientation);
		const end = squarePoint(to, rect, this.board.orientation);
		const source = document.elementFromPoint(...start) ?? board;
		const destination = document.elementFromPoint(...end) ?? board;
		try {
			if (typeof view.PointerEvent === 'function') {
				const pointerEvent = (
					type: string,
					point: [number, number],
					buttons: number
				) =>
					new view.PointerEvent(type, {
						bubbles: true,
						cancelable: true,
						composed: true,
						pointerId: 1,
						pointerType: 'mouse',
						isPrimary: true,
						buttons,
						clientX: point[0],
						clientY: point[1],
					});
				source.dispatchEvent(pointerEvent('pointerdown', start, 1));
				destination.dispatchEvent(pointerEvent('pointermove', end, 1));
				destination.dispatchEvent(pointerEvent('pointerup', end, 0));
			} else {
				const mouseEvent = (
					type: string,
					point: [number, number],
					buttons: number
				) =>
					new view.MouseEvent(type, {
						bubbles: true,
						cancelable: true,
						button: 0,
						buttons,
						clientX: point[0],
						clientY: point[1],
					});
				source.dispatchEvent(mouseEvent('mousedown', start, 1));
				destination.dispatchEvent(mouseEvent('mousemove', end, 1));
				destination.dispatchEvent(mouseEvent('mouseup', end, 0));
			}
		} catch (error) {
			this.status.textContent = `Auto-move failed: ${this.errorText(error)}`;
			return false;
		}
		return true;
	}

	private inspect(): void {
		if (!this.document) return;
		this.observe(this.document);
		const detected = detectBoard(this.document, this.previousFen);
		if (!detected) {
			this.board = null;
			this.clearArrows();
			if (this.open && !this.manual)
				this.status.textContent = 'Chess.com board not detected';
			return;
		}
		this.board = detected;
		if (!this.manual) {
			const changed = detected.fen !== this.currentFen;
			this.currentFen = detected.fen;
			this.previousFen = detected.fen;
			this.fenInput.value = detected.fen;
			if (changed) {
				this.status.textContent = 'Board detected';
				this.runAnalysis();
			}
		}
		this.drawArrows();
	}

	private observe(document: Document): void {
		for (const root of rootsOf(document)) {
			if (this.observedRoots.has(root)) continue;
			this.observedRoots.add(root);
			this.observer.observe(root, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: [
					'class',
					'data-fen',
					'data-position',
					'data-turn',
				],
			});
		}
	}

	private renderAnalysis(): void {
		const variations = [...this.variationsMap.values()].sort(
			(a, b) => a.multipv - b.multipv
		);
		const best = variations[0];
		const side = (this.currentFen.split(/\s+/)[1] ?? 'w') as ChessSide;
		const evaluation = formatEvaluation(best);
		this.evaluation.textContent = evaluation;
		this.bestMove.textContent = `Best move: ${best?.pv[0] ?? '-'}`;
		const score = evaluationForWhite(best, side);
		const percent = Math.max(
			4,
			Math.min(96, 50 + 50 * Math.tanh(score / 400))
		);
		this.bar.style.height = `${percent}%`;
		this.variations.replaceChildren(
			...variations.map((variation, index) => {
				const row = document.createElement('div');
				row.className = 'chess-analyzer-variation';
				const scoreElement = document.createElement('span');
				scoreElement.style.color = variationColors[index] ?? '#aab3c2';
				scoreElement.textContent = formatEvaluation(variation);
				const moves = document.createElement('span');
				moves.textContent = variation.pv.slice(0, 8).join(' ');
				row.append(scoreElement, moves);
				return row;
			})
		);
		this.drawArrows();
	}

	private drawArrows(): void {
		if (!this.open || !this.board) {
			this.clearArrows();
			return;
		}
		const bounds = this.board.board.getBoundingClientRect();
		const rect = new DOMRect(
			bounds.left + this.board.offsetX,
			bounds.top + this.board.offsetY,
			bounds.width,
			bounds.height
		);
		if (rect.width < 160 || rect.height < 160) {
			this.clearArrows();
			return;
		}
		const moves = [...this.variationsMap.values()]
			.sort((a, b) => a.multipv - b.multipv)
			.slice(0, 3)
			.map((variation) => variation.pv[0])
			.filter(Boolean);
		const definitions = moves
			.map(
				(_move, index) =>
					`<marker id="chess-arrow-${index}" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L0,6 L6,3 z" fill="${variationColors[index]}"></path></marker>`
			)
			.join('');
		const arrows = moves
			.map((move, index) => {
				const squares = moveToSquares(move);
				if (!squares) return '';
				const start = squarePoint(
					squares[0],
					rect,
					this.board!.orientation
				);
				const end = squarePoint(
					squares[1],
					rect,
					this.board!.orientation
				);
				const dx = end[0] - start[0];
				const dy = end[1] - start[1];
				const length = Math.hypot(dx, dy) || 1;
				const shorten = Math.min(rect.width / 20, 16);
				const adjustedEnd = [
					end[0] - (dx / length) * shorten,
					end[1] - (dy / length) * shorten,
				];
				return `<line x1="${start[0]}" y1="${start[1]}" x2="${adjustedEnd[0]}" y2="${adjustedEnd[1]}" stroke="${variationColors[index]}" stroke-width="${Math.max(5, rect.width / 110)}" stroke-linecap="round" opacity="0.82" marker-end="url(#chess-arrow-${index})"></line>`;
			})
			.join('');
		this.arrowLayer.innerHTML = `<svg width="100%" height="100%" viewBox="0 0 ${window.innerWidth} ${window.innerHeight}" preserveAspectRatio="none"><defs>${definitions}</defs>${arrows}</svg>`;
	}

	private clearArrows(): void {
		this.arrowLayer.replaceChildren();
	}

	private analyzeManualFen(): void {
		const fen = normalizeFen(this.fenInput.value);
		if (!fen) {
			this.status.textContent = 'Invalid FEN';
			return;
		}
		this.manual = true;
		this.currentFen = fen;
		this.fenInput.value = fen;
		this.status.textContent = 'Manual position';
		this.start();
	}

	private async copyFen(): Promise<void> {
		try {
			await navigator.clipboard.writeText(this.currentFen);
			this.status.textContent = 'FEN copied';
		} catch (error) {
			this.status.textContent = `Copy failed: ${this.errorText(error)}`;
		}
	}

	private makeDraggable(): void {
		const header = this.panel.querySelector<HTMLElement>(
			'.chess-analyzer-header'
		);
		if (!header) return;
		let startX = 0;
		let startY = 0;
		let left = 0;
		let top = 0;
		header.addEventListener('pointerdown', (event) => {
			if ((event.target as HTMLElement).closest('button')) return;
			const rect = this.panel.getBoundingClientRect();
			startX = event.clientX;
			startY = event.clientY;
			left = rect.left;
			top = rect.top;
			header.setPointerCapture(event.pointerId);
		});
		header.addEventListener('pointermove', (event) => {
			if (!header.hasPointerCapture(event.pointerId)) return;
			const maxLeft = Math.max(
				8,
				window.innerWidth - this.panel.offsetWidth - 8
			);
			const maxTop = Math.max(
				8,
				window.innerHeight - this.panel.offsetHeight - 8
			);
			this.panel.style.left = `${Math.max(8, Math.min(maxLeft, left + event.clientX - startX))}px`;
			this.panel.style.top = `${Math.max(8, Math.min(maxTop, top + event.clientY - startY))}px`;
			this.panel.style.right = 'auto';
		});
		header.addEventListener('pointerup', (event) =>
			header.releasePointerCapture(event.pointerId)
		);
	}

	private errorText(error: unknown): string {
		return error instanceof Error ? error.message : 'unknown error';
	}
}
