// SPDX-License-Identifier: MIT
//
// What each Gemini Live model is sent on a new connection, exactly as the real
// @google/genai SDK writes it on the socket (a local WebSocket server stands in
// for the API): the setup message of a fresh session in audio and text response
// modes, and, for a reconnect that replays the conversation, the setup message
// and the replay that follows it. Each model and case has its own snapshot file
// under __snapshots__/gemini-live-setup/, so a change to one model's setup
// changes that model's files and no others.

import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { GeminiLiveTransport } from '../../src/transport/gemini-live-transport.js';
import type { ToolDefinition } from '../../src/types/tool.js';
import type { ReplayItem } from '../../src/types/transport.js';

const MODELS = [
	'gemini-2.5-flash-native-audio-preview-12-2025',
	'gemini-3.1-flash-live-preview',
	'gemini-3.8-live',
	'gemini-3.8-live-extended-thinking',
	'gemini-4-live',
	// An id no model check recognizes: what any model the checks do not know is sent.
	'unknown-live-model',
] as const;

type Model = (typeof MODELS)[number];
type Case = 'audio' | 'text' | 'replay';

/** Every client message of one connection, in order. */
const connections: unknown[][] = [];
let server: WebSocketServer;

beforeAll(async () => {
	server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await new Promise<void>((resolve) => server.once('listening', () => resolve()));
	server.on('connection', (socket) => {
		const messages: unknown[] = [];
		connections.push(messages);
		socket.on('message', (data) => {
			messages.push(JSON.parse(data.toString()));
			if (messages.length === 1) socket.send(JSON.stringify({ setupComplete: {} }));
		});
	});
	const { port } = server.address() as AddressInfo;
	// The SDK reads it when a client is built, so every client the transport builds dials the server.
	vi.stubEnv('GOOGLE_GEMINI_BASE_URL', `http://127.0.0.1:${port}`);
});

afterAll(async () => {
	vi.unstubAllEnvs();
	for (const client of server.clients) client.terminate();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

const lookupOrder: ToolDefinition = {
	name: 'lookup_order',
	description: 'Look up an order by its number',
	parameters: z.object({ orderNumber: z.string() }),
	execution: 'inline',
	execute: async () => 'shipped',
};

const HISTORY: ReplayItem[] = [
	{ type: 'text', role: 'user', text: 'Where is order 1234?' },
	{ type: 'tool_call', id: 'call-1', name: 'lookup_order', args: { orderNumber: '1234' } },
	{ type: 'tool_result', id: 'call-1', name: 'lookup_order', result: 'shipped' },
	{ type: 'text', role: 'assistant', text: 'Order 1234 has shipped.' },
];

async function until(done: () => boolean): Promise<void> {
	for (let waited = 0; !done(); waited += 5) {
		if (waited > 2000) throw new Error('timed out waiting for the server to receive a message');
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/** The setup message of a fresh session, or, for `replay`, every message of the
 *  connection a reconnect with conversation history (and no resumption handle) opens. */
async function sent(model: Model, kind: Case): Promise<unknown> {
	const transport = new GeminiLiveTransport(
		{
			apiKey: 'test-key',
			model,
			systemInstruction: 'You are a helpful assistant.',
			speechConfig: { voiceName: 'Puck' },
			tools: [lookupOrder],
		},
		{},
	);
	try {
		if (kind === 'text') {
			await transport.connect({
				auth: { type: 'api_key', apiKey: 'test-key' },
				model,
				responseModality: 'text',
			});
		} else {
			await transport.connect();
		}
		const first = connections.length - 1;
		if (kind !== 'replay') return connections[first]?.[0];
		await transport.reconnect({ conversationHistory: HISTORY });
		expect(connections).toHaveLength(first + 2);
		const replacement = connections[first + 1] as unknown[];
		await until(() => replacement.length >= 2);
		return replacement;
	} finally {
		await transport.disconnect();
	}
}

describe('Gemini Live setup message per model', () => {
	const cases = MODELS.flatMap((model) =>
		(['audio', 'text', 'replay'] as const).map((kind) => [model, kind] as const),
	);
	it.each(cases)('%s, %s', async (model, kind) => {
		const messages = await sent(model, kind);
		await expect(`${JSON.stringify(messages, null, '\t')}\n`).toMatchFileSnapshot(
			`__snapshots__/gemini-live-setup/${model}.${kind}.json`,
		);
	});
});
