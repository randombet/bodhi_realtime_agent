// SPDX-License-Identifier: MIT

import { GoogleGenAI } from '@google/genai';

/**
 * Gemini Developer API version of every `@google/genai` client this package
 * builds, unless a credential names its own. The Developer API serves Live only
 * on v1beta, and some preview models too, while the SDK defaults to v1 since 3.0.
 */
export const GEMINI_DEVELOPER_API_VERSION = 'v1beta';

/**
 * A client for a static API key. On the Gemini Developer API it names
 * {@link GEMINI_DEVELOPER_API_VERSION}. A client the SDK's environment variables
 * route to Vertex AI keeps the SDK's own default (v1beta1), which 3.0 left as it
 * was.
 */
export function geminiApiKeyClient(apiKey: string | undefined): GoogleGenAI {
	const client = new GoogleGenAI({
		apiKey,
		httpOptions: { apiVersion: GEMINI_DEVELOPER_API_VERSION },
	});
	return client.vertexai ? new GoogleGenAI({ apiKey }) : client;
}
