// SPDX-License-Identifier: MIT
//
// The examples' Gemini image and video clients over the real @google/genai SDK, with a
// local HTTP server standing in for the API: image requests go to v1beta, a video tool
// without a Vertex AI client answers VIDEO_NEEDS_VERTEX instead of calling Veo, and on
// Vertex AI the tools' video calls run through to the saved file.

import { readFile, readdir, unlink } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { geminiApiKeyClient } from '../../src/transport/gemini-api-client.js';
import { VIDEO_NEEDS_VERTEX, geminiVideoClient } from '../lib/gemini-media.js';

/** Each request's method and path. */
const requests: string[] = [];
const VIDEO_OPERATION = 'publishers/google/models/veo-3.1-generate-preview/operations/video-1';
/** The video Vertex AI returns inline, as it does when no output storage URI is set. */
const VIDEO_BYTES = 'not-really-an-mp4';
let server: Server;
let baseUrl: string;

beforeAll(async () => {
	server = createServer((req, res) => {
		requests.push(`${req.method} ${req.url}`);
		req.resume();
		res.setHeader('content-type', 'application/json');
		const url = req.url ?? '';
		res.end(
			JSON.stringify(
				url.includes(':predictLongRunning')
					? { name: VIDEO_OPERATION }
					: url.includes(':fetchPredictOperation')
						? {
								name: VIDEO_OPERATION,
								done: true,
								response: {
									videos: [
										{
											bytesBase64Encoded: Buffer.from(VIDEO_BYTES).toString('base64'),
											mimeType: 'video/mp4',
										},
									],
								},
							}
						: { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] },
			),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
	// Clear what a developer's shell may set, so each test picks its own backend.
	for (const name of [
		'GOOGLE_GENAI_USE_VERTEXAI',
		'GOOGLE_GENAI_USE_ENTERPRISE',
		'GOOGLE_GENAI_API_VERSION',
		'GOOGLE_CLOUD_PROJECT',
		'GOOGLE_CLOUD_LOCATION',
	])
		vi.stubEnv(name, undefined);
	vi.stubEnv('GOOGLE_GEMINI_BASE_URL', baseUrl);
	vi.stubEnv('GOOGLE_VERTEX_BASE_URL', baseUrl);
});

afterEach(() => {
	vi.unstubAllEnvs();
	requests.length = 0;
});

afterAll(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Each request's path without its query and leading slashes. */
const paths = () => requests.map((r) => r.split('?')[0].replace(/ \/+/, ' '));

describe('the image client', () => {
	it('sends an image request to v1beta', async () => {
		await geminiApiKeyClient('k').models.generateContent({
			model: 'gemini-2.5-flash-image',
			contents: 'a cat',
		});
		expect(paths()).toEqual(['POST v1beta/models/gemini-2.5-flash-image:generateContent']);
	});

	it('control: an unpinned client sends it to v1, the SDK 3 default', async () => {
		await new GoogleGenAI({ apiKey: 'k' }).models.generateContent({
			model: 'gemini-2.5-flash-image',
			contents: 'a cat',
		});
		expect(paths()).toEqual(['POST v1/models/gemini-2.5-flash-image:generateContent']);
	});
});

describe('the video client', () => {
	it('is none for a Developer API key, and the message says Vertex AI is needed', () => {
		expect(geminiVideoClient('k')).toBeNull();
		expect(VIDEO_NEEDS_VERTEX).toMatch(/needs a Vertex AI client/);
	});

	it('control: Veo on a Developer API client throws inside the SDK', async () => {
		await expect(
			new GoogleGenAI({ apiKey: 'k' }).models.generateVideos({
				model: 'veo-3.1-generate-preview',
				source: { prompt: 'a cat' },
			}),
		).rejects.toThrow(/only supported by the Gemini Enterprise Agent Platform/);
		expect(requests).toEqual([]);
	});

	it("is the Vertex AI client when the environment routes the key there, and runs the tools' video calls", async () => {
		vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', 'true');
		const ai = geminiVideoClient('k');
		if (!ai) throw new Error('expected a Vertex AI client');
		expect(ai.vertexai).toBe(true);
		// The calls each video tool makes, in its order.
		let operation = await ai.models.generateVideos({
			model: 'veo-3.1-generate-preview',
			prompt: 'a cat',
		});
		expect(operation.name).toBe(VIDEO_OPERATION);
		while (!operation.done) operation = await ai.operations.getVideosOperation({ operation });
		const video = operation.response?.generatedVideos?.[0]?.video;
		// Vertex AI returns the bytes and no uri; the tools' guard takes either.
		expect(video?.uri).toBeUndefined();
		if (!video?.uri && !video?.videoBytes) throw new Error('no video returned');
		const tmpPath = join(tmpdir(), `gemini-media-test-${process.pid}-${Date.now()}.mp4`);
		// Control: the bare Video has no uri to name a file by, so the SDK refuses it.
		await expect(ai.files.download({ file: video, downloadPath: tmpPath })).rejects.toThrow(
			/Could not extract file name/,
		);
		await ai.files.download({ file: { video }, downloadPath: tmpPath });
		try {
			expect(await readFile(tmpPath, 'utf8')).toBe(VIDEO_BYTES);
		} finally {
			await unlink(tmpPath).catch(() => {});
		}
		expect(paths()).toHaveLength(2);
		expect(paths()[0]).toMatch(/^POST .*veo-3\.1-generate-preview:predictLongRunning$/);
		expect(paths()[1]).toMatch(/^POST .*veo-3\.1-generate-preview:fetchPredictOperation$/);
	});
});

// The examples' own @google/genai is this package's; examples/livekit pins its own.
const EXAMPLES = fileURLToPath(new URL('..', import.meta.url));
async function exampleSources(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!['livekit', 'node_modules', 'test'].includes(entry.name))
				out.push(...(await exampleSources(path)));
		} else if (entry.name.endsWith('.ts')) out.push(path);
	}
	return out;
}

it('no example builds a Gemini client of its own, so none falls back to v1 or calls Veo on it', async () => {
	const own: string[] = [];
	for (const file of await exampleSources(EXAMPLES)) {
		if ((await readFile(file, 'utf8')).includes('new GoogleGenAI('))
			own.push(relative(EXAMPLES, file));
	}
	expect(own).toEqual([]);
});
