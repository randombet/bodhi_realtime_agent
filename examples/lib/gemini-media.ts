// SPDX-License-Identifier: MIT
//
// The Gemini client behind the examples' Veo video tools.

import type { GoogleGenAI } from '@google/genai';
import { geminiApiKeyClient } from '../../src/transport/gemini-api-client.js';

/** What a video tool answers when it has no Vertex AI client: since @google/genai 3.0,
 *  `generateVideos` (Veo) runs only on Vertex AI. */
export const VIDEO_NEEDS_VERTEX =
	'Video generation needs a Vertex AI client: since @google/genai 3.0, Veo (generateVideos) is not available with a Gemini Developer API key. Set GOOGLE_GENAI_USE_VERTEXAI=true and Vertex AI credentials to use it.';

/** The client a video tool uses: the library's static-key client when the SDK's
 *  environment variables route it to Vertex AI, else `null`, and the tool answers
 *  {@link VIDEO_NEEDS_VERTEX} instead of calling the SDK. */
export function geminiVideoClient(apiKey: string | undefined): GoogleGenAI | null {
	const ai = geminiApiKeyClient(apiKey);
	return ai.vertexai ? ai : null;
}
