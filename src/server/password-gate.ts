import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SiteHandler } from './handler.ts';

const loginPath = '/__auth/login';
const logoutPath = '/__auth/logout';
const cookieName = 'site_session';
const maxSessionAge = 7 * 24 * 60 * 60;
const maxBodyBytes = 4096;

export interface PasswordGateOptions {
	password?: string;
	secret?: string;
	required?: boolean;
	secureCookies?: boolean;
}

function send(
	res: ServerResponse,
	status: number,
	body: string,
	headers: Record<string, string> = {}
) {
	res.writeHead(status, {
		'Cache-Control': 'no-store',
		'Content-Type': 'text/html; charset=utf-8',
		'Content-Length': Buffer.byteLength(body),
		...headers,
	});
	res.end(body);
}

function loginPage(error = false) {
	return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title></head>
<body>
<main>
<h1>Sign in</h1>
${error ? '<p role="alert">That password was not accepted.</p>' : ''}
<form method="post" action="${loginPath}">
<label for="password">Site password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Continue</button>
</form>
</main>
</body>
</html>`;
}

function cookieValue(req: IncomingMessage): string | undefined {
	for (const cookie of (req.headers.cookie || '').split(';')) {
		const separator = cookie.indexOf('=');
		if (separator >= 0 && cookie.slice(0, separator).trim() === cookieName)
			return cookie.slice(separator + 1).trim();
	}
	return undefined;
}

function readForm(req: IncomingMessage): Promise<string | null> {
	return new Promise((resolve, reject) => {
		let body = '';
		let tooLarge = false;
		req.setEncoding('utf8');
		req.on('data', (chunk: string) => {
			if (tooLarge) return;
			body += chunk;
			if (Buffer.byteLength(body) > maxBodyBytes) tooLarge = true;
		});
		req.on('end', () => resolve(tooLarge ? null : body));
		req.on('error', reject);
	});
}

export function createPasswordGate(
	next: SiteHandler,
	options: PasswordGateOptions = {}
) {
	const password = options.password ?? process.env.SITE_PASSWORD;
	const secret = options.secret ?? process.env.SITE_AUTH_SECRET;
	const required =
		options.required ?? process.env.SITE_AUTH_REQUIRED === 'true';
	if (required && (!password || !secret))
		throw new Error(
			'Password gate is required but SITE_PASSWORD or SITE_AUTH_SECRET is missing.'
		);
	if ((password && !secret) || (!password && secret))
		throw new Error(
			'SITE_PASSWORD and SITE_AUTH_SECRET must be configured together.'
		);
	if (password && password.length < 16)
		throw new Error('SITE_PASSWORD must be at least 16 characters long.');
	if (secret && Buffer.byteLength(secret) < 32)
		throw new Error('SITE_AUTH_SECRET must be at least 32 bytes long.');

	const enabled = !!password && !!secret;
	const expectedPassword = password
		? createHash('sha256').update(password).digest()
		: undefined;
	const sign = (issuedAt: number) =>
		createHmac('sha256', secret ?? '')
			.update(`v1.${issuedAt}`)
			.digest('base64url');
	const isAuthenticated = (req: IncomingMessage) => {
		if (!enabled) return true;
		const token = cookieValue(req);
		const match = token?.match(/^v1\.(\d{10,13})\.([A-Za-z0-9_-]{43})$/);
		if (!match) return false;
		const issuedAt = Number(match[1]);
		const now = Math.floor(Date.now() / 1000);
		if (
			!Number.isSafeInteger(issuedAt) ||
			issuedAt > now + 60 ||
			now - issuedAt > maxSessionAge
		)
			return false;
		const actual = Buffer.from(match[2], 'base64url');
		const expected = Buffer.from(sign(issuedAt), 'base64url');
		return (
			actual.length === expected.length &&
			timingSafeEqual(actual, expected)
		);
	};
	const cookieOptions = [
		'Path=/',
		'HttpOnly',
		'SameSite=Strict',
		(options.secureCookies ??
		process.env.SITE_AUTH_SECURE_COOKIE !== 'false')
			? 'Secure'
			: '',
	].filter(Boolean);

	const handler: SiteHandler = (req, res) => {
		const path = new URL(req.url || '/', 'http://localhost').pathname;
		if (enabled && path === loginPath) {
			if (req.method === 'GET') return send(res, 200, loginPage());
			if (req.method !== 'POST')
				return send(res, 405, 'Method Not Allowed', {
					Allow: 'GET, POST',
				});
			void readForm(req)
				.then((body) => {
					if (body === null)
						return send(res, 413, 'Request Entity Too Large');
					const supplied =
						new URLSearchParams(body).get('password') ?? '';
					const actual = createHash('sha256')
						.update(supplied)
						.digest();
					if (
						!expectedPassword ||
						!timingSafeEqual(actual, expectedPassword)
					)
						return send(res, 401, loginPage(true));
					const issuedAt = Math.floor(Date.now() / 1000);
					const value = `v1.${issuedAt}.${sign(issuedAt)}`;
					res.writeHead(303, {
						'Cache-Control': 'no-store',
						Location: '/',
						'Set-Cookie': `${cookieName}=${value}; Max-Age=${maxSessionAge}; ${cookieOptions.join('; ')}`,
					});
					res.end();
				})
				.catch((error: unknown) => {
					console.error(
						'Password gate could not read login request.',
						error
					);
					send(res, 400, 'Bad Request');
				});
			return;
		}
		if (enabled && path === logoutPath && req.method === 'POST') {
			if (!isAuthenticated(req)) return send(res, 401, loginPage());
			res.writeHead(303, {
				'Cache-Control': 'no-store',
				Location: loginPath,
				'Set-Cookie': `${cookieName}=; Max-Age=0; ${cookieOptions.join('; ')}`,
			});
			return res.end();
		}
		if (enabled && !isAuthenticated(req)) {
			res.writeHead(303, {
				'Cache-Control': 'no-store',
				Location: loginPath,
			});
			return res.end();
		}
		next(req, res);
	};

	return { handler, isAuthenticated, enabled };
}
