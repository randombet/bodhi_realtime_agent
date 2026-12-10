// SPDX-License-Identifier: MIT
//
// The Gemini Live transport over the real @google/genai SDK, with a local
// WebSocket server standing in for the API: the API version every client the
// transport builds dials, and a socket that closes or cannot open before
// setupComplete, which since SDK 3.0 also rejects live.connect(). connect(),
// reconnect() and transferSession() then fail at once, as they did before,
// instead of waiting out the connect deadline, and a later connect works.

import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { GEMINI_DEVELOPER_API_VERSION } from '../../src/transport/gemini-api-client.js';
import {
	type GeminiCredential,
	GeminiLiveTransport,
} from '../../src/transport/gemini-live-transport.js';
import type { ReplayItem } from '../../src/types/transport.js';

/** What the server does with a connection's setup message. */
let mode: 'setup' | 'close-before-setup' = 'setup';
/** The request path of every connection, and its client messages. */
const dials: Array<{ url: string; messages: unknown[] }> = [];
let server: WebSocketServer;
let baseUrl: string;

beforeAll(async () => {
	server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await new Promise<void>((resolve) => server.once('listening', () => resolve()));
	server.on('connection', (socket, req) => {
		const dial = { url: req.url ?? '', messages: [] as unknown[] };
		dials.push(dial);
		socket.on('message', (data) => {
			dial.messages.push(JSON.parse(data.toString()));
			if (dial.messages.length > 1) return;
			if (mode === 'close-before-setup')
				socket.close(1007, 'Request contains an invalid argument.');
			else socket.send(JSON.stringify({ setupComplete: {} }));
		});
	});
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
	vi.unstubAllEnvs();
	mode = 'setup';
	dials.length = 0;
});

afterAll(async () => {
	for (const client of server.clients) client.terminate();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The SDK reads it when a client is built: every client built after this dials `url`. */
const dialTo = (url: string) => vi.stubEnv('GOOGLE_GEMINI_BASE_URL', url);

/** Each dial's request path and query, without its leading slashes (the SDK's count varies). */
const dialed = () => dials.map((d) => d.url.replace(/^\/+/, ''));

/** A base URL nothing listens on. */
async function refusingUrl(): Promise<string> {
	const closed = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await new Promise<void>((resolve) => closed.once('listening', () => resolve()));
	const { port } = closed.address() as AddressInfo;
	await new Promise<void>((resolve) => closed.close(() => resolve()));
	return `http://127.0.0.1:${port}`;
}

const HISTORY: ReplayItem[] = [
	{ type: 'text', role: 'user', text: 'Where is order 1234?' },
	{ type: 'text', role: 'assistant', text: 'Order 1234 has shipped.' },
];

// Far beyond how long a failure takes to arrive: a connect that waited for its
// deadline would fail this test by timing out, not pass it late.
const DEADLINE_MS = 30_000;

const keyTransport = () =>
	new GeminiLiveTransport({ apiKey: 'test-key', connectTimeoutMs: DEADLINE_MS }, {});

describe('API version', () => {
	it(`dials the ${GEMINI_DEVELOPER_API_VERSION} Live endpoint with a static key`, async () => {
		expect(GEMINI_DEVELOPER_API_VERSION).toBe('v1beta');
		dialTo(baseUrl);
		const transport = keyTransport();
		await transport.connect();
		await transport.disconnect();
		expect(dialed().map((url) => url.split('?')[0])).toEqual([
			'ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
		]);
	});

	it('dials v1beta after connect(config) builds a new client from its key', async () => {
		dialTo(baseUrl);
		const transport = keyTransport();
		await transport.connect({
			auth: { type: 'api_key', apiKey: 'other-key' },
			model: 'gemini-3.8-live',
		});
		await transport.disconnect();
		expect(dialed()).toEqual([
			'ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=other-key',
		]);
	});

	it('leaves a client the environment routes to Vertex AI on the SDK default, v1beta1', async () => {
		vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', 'true');
		vi.stubEnv('GOOGLE_VERTEX_BASE_URL', baseUrl);
		const transport = keyTransport();
		await transport.connect();
		await transport.disconnect();
		expect(dialed().map((url) => url.split('?')[0])).toEqual([
			'ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent',
		]);
	});

	it.each([
		[{ apiKey: 'provider-key' }, 'v1beta.GenerativeService.BidiGenerateContent?key=provider-key'],
		[
			{ apiKey: 'auth_tokens/t1', apiVersion: 'v1alpha' },
			'v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens/t1',
		],
	])('with a credential provider, credential %j dials %s', async (credential, endpoint) => {
		dialTo(baseUrl);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const transport = new GeminiLiveTransport(
			{
				credentialProvider: async (): Promise<GeminiCredential> => ({
					...credential,
					expiresAtMs: Date.now() + 3_600_000,
				}),
				connectTimeoutMs: DEADLINE_MS,
			},
			{},
		);
		await transport.connect();
		await transport.disconnect();
		warn.mockRestore();
		expect(dialed()).toEqual([`ws/google.ai.generativelanguage.${endpoint}`]);
	});
});

describe('a socket that fails before setupComplete', () => {
	it('fails connect() at once with the close code and reason when the server closes', async () => {
		dialTo(baseUrl);
		mode = 'close-before-setup';
		const transport = keyTransport();
		const onClose = vi.fn();
		transport.onClose = onClose;
		await expect(transport.connect()).rejects.toThrow(
			'Gemini socket closed before setupComplete (code=1007): Request contains an invalid argument.',
		);
		expect(onClose).toHaveBeenCalledWith(1007, 'Request contains an invalid argument.');
		expect(transport.isConnected).toBe(false);

		// The failure leaves nothing behind: the next connect works.
		mode = 'setup';
		await transport.connect();
		expect(transport.isConnected).toBe(true);
		await transport.disconnect();
	});

	it('fails connect() at once when the connection is refused', async () => {
		dialTo(await refusingUrl());
		const transport = keyTransport();
		await expect(transport.connect()).rejects.toThrow(/before setup/);
		expect(transport.isConnected).toBe(false);
	});

	it('fails reconnect() at once, and replays nothing', async () => {
		dialTo(baseUrl);
		const transport = keyTransport();
		await transport.connect();
		mode = 'close-before-setup';
		await expect(transport.reconnect({ conversationHistory: HISTORY })).rejects.toThrow(
			'Gemini socket closed before setupComplete (code=1007)',
		);
		expect(transport.isConnected).toBe(false);
		expect(dials).toHaveLength(2);
		expect(dials[1]?.messages).toHaveLength(1);

		mode = 'setup';
		await transport.reconnect({ conversationHistory: HISTORY });
		expect(transport.isConnected).toBe(true);
		await transport.disconnect();
	});

	it('fails transferSession() at once, and replays nothing', async () => {
		dialTo(baseUrl);
		const transport = keyTransport();
		await transport.connect();
		mode = 'close-before-setup';
		await expect(
			transport.transferSession(
				{ instructions: 'You are the billing agent.' },
				{ conversationHistory: HISTORY },
			),
		).rejects.toThrow('Gemini socket closed before setupComplete (code=1007)');
		expect(transport.isConnected).toBe(false);
		expect(dials).toHaveLength(2);
		expect(dials[1]?.messages).toHaveLength(1);
	});
});
