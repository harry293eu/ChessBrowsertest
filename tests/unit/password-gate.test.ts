import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SiteHandler } from '../../src/server/handler.ts';
import { createPasswordGate } from '../../src/server/password-gate.ts';
import { serve } from '../helpers/http.ts';

const password = 'correct horse battery staple';
const secret = 'a'.repeat(32);
const site: SiteHandler = (_req, res) => {
	res.end('site');
};

describe('site password gate', () => {
	test('Protects HTTP routes and grants access with a signed session cookie.', async (t) => {
		const gate = createPasswordGate(site, {
			password,
			secret,
			secureCookies: true,
		});
		const app = await serve(gate.handler);
		t.after(() => app.close());

		const denied = await app.inject('/private');
		assert.equal(denied.statusCode, 303);
		assert.equal(denied.headers.location, '/__auth/login');

		const login = await app.inject('/__auth/login');
		assert.equal(login.statusCode, 200);
		assert.match(login.body, /name="password"/);

		const postLogin = (value: string) =>
			fetch(`${app.origin}/__auth/login`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
				},
				body: new URLSearchParams({ password: value }),
				redirect: 'manual',
			});
		const invalid = await postLogin('wrong password');
		assert.equal(invalid.status, 401);
		const accepted = await postLogin(password);
		assert.equal(accepted.status, 303);
		const cookie = accepted.headers.get('set-cookie');
		assert.ok(cookie?.includes('HttpOnly'));
		assert.ok(cookie?.includes('Secure'));
		const response = await app.inject({
			url: '/private',
			headers: { cookie: cookie?.split(';')[0] ?? '' },
		});
		assert.equal(response.statusCode, 200);
		assert.equal(response.body, 'site');

		const tampered = await app.inject({
			url: '/private',
			headers: { cookie: 'site_session=v1.1234567890.badsignature' },
		});
		assert.equal(tampered.statusCode, 303);

		const logout = await fetch(`${app.origin}/__auth/logout`, {
			method: 'POST',
			headers: { cookie: cookie?.split(';')[0] ?? '' },
			redirect: 'manual',
		});
		assert.equal(logout.status, 303);
		assert.equal(logout.headers.get('location'), '/__auth/login');
	});

	test('Rejects partial configuration and requires secrets when configured.', () => {
		assert.throws(
			() => createPasswordGate(site, { required: true }),
			/SITE_PASSWORD or SITE_AUTH_SECRET is missing/
		);
		assert.throws(
			() => createPasswordGate(site, { password }),
			/must be configured together/
		);
		assert.throws(
			() => createPasswordGate(site, { password: 'short', secret }),
			/at least 16 characters/
		);
	});
});
