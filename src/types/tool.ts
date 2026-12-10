import type { z } from 'zod';

/**
 * How a tool is executed relative to the Gemini audio stream.
 * - `inline`: Executed synchronously — Gemini waits for the result before continuing.
 * - `background`: Handed off to a subagent — Gemini continues speaking while it runs.
 */
/** Gemini Live `FunctionDeclaration.behavior`. */
export type FunctionBehavior = 'BLOCKING' | 'NON_BLOCKING';

export type ToolExecution = 'inline' | 'background';

/**
 * Declares a tool that Gemini can invoke during a voice session.
 * The framework converts the Zod schema to a Gemini function declaration,
 * validates arguments at runtime, and routes execution based on the `execution` mode.
 */
export interface ToolDefinition {
	/** Unique tool name (must match across declaration and execution). */
	name: string;
	/** Description shown to the model to guide tool selection. */
	description: string;
	/** Zod schema used for both Gemini declaration and runtime argument validation. */
	parameters: z.ZodSchema;
	/** Whether this tool runs inline (blocking) or in the background (non-blocking). */
	execution: ToolExecution;
	/** Tool-result delivery scheduling hint. Default `'immediate'` for inline tools.
	 *  - `'immediate'`: send result and trigger a model response (default).
	 *  - `'silent'`: send the result item to the conversation but do NOT trigger
	 *    a model response. Useful for tools that are purely informational (e.g.
	 *    `set_transcription_mode` whose result the user doesn't need spoken back).
	 *  - `'when_idle'` / `'interrupt'`: less common, see `TransportToolResult.scheduling`.
	 *  Set on the tool definition so the model never sees the scheduling — it's a
	 *  framework-side delivery hint. */
	scheduling?: 'immediate' | 'when_idle' | 'silent' | 'interrupt';
	/** For background tools: message sent to Gemini immediately so it can acknowledge the request. */
	pendingMessage?: string;
	/** Gemini Live function-call behavior for this tool. `'NON_BLOCKING'` lets the model keep
	 *  talking while the call runs; `'BLOCKING'` makes it wait for the result. Unset falls back
	 *  to the transport's `functionBehavior`. If that is unset too, gemini-3.8-live and
	 *  gemini-4-live get `'BLOCKING'`, since their own default runs a call asynchronously; every
	 *  other model, gemini-3.8-live-extended-thinking included, is sent no behavior and keeps
	 *  its own default (`defaultsToBlockingBehavior` in the Gemini transport).
	 *  `'BLOCKING'` is ignored, with a warning, on gemini-3.8-live-extended-thinking, which
	 *  refuses it at setup. Ignored by non-Gemini transports. */
	behavior?: FunctionBehavior;
	/** Execution timeout in milliseconds (default 30 000). */
	timeout?: number;
	/** Execute the tool with validated arguments and an abort-aware context. */
	execute(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/**
 * Runtime context provided to a tool's execute function.
 * Includes identifiers for correlation and an AbortSignal for cancellation.
 */
export interface ToolContext {
	/** Unique identifier for this specific tool invocation. */
	toolCallId: string;
	/** Name of the agent that owns this tool. */
	agentName: string;
	/** Session in which this tool call is happening. */
	sessionId: string;
	/** Aborted when the tool call is cancelled (user interruption or timeout). */
	abortSignal: AbortSignal;
	/** Send a JSON message to the connected client (delivered as a WebSocket
	 *  text frame). Core frames, registered `ClientProtocolServerExtensions`,
	 *  or an application `HostClientFrame` whose `type` is not a core frame
	 *  type; malformed core frames fail to compile. */
	sendJsonToClient?<T extends string>(
		message:
			| import('./client-protocol.js').AnyServerToClientMessage
			| import('./client-protocol.js').HostClientFrame<T>,
	): void;
	/**
	 * Set an active directive by category key.
	 * Directives are reinforced every turn via sendClientContent injection,
	 * keeping them fresh in Gemini's context to prevent behavioral drift.
	 * Pass null to clear a directive.
	 *
	 * @param scope — `'session'` persists across agent transfers (e.g. pacing);
	 *                `'agent'` (default) is cleared on agent transfer.
	 */
	setDirective?(key: string, value: string | null, scope?: 'session' | 'agent'): void;
}
