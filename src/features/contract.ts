/**
 * The tool contract the functional layer hands to the layers above.
 *
 * Protocol layers may declare tools, but they do so through this module, so
 * they never import a pi package directly.
 */
export { Type, type Static, type TSchema } from "@earendil-works/pi-ai";
/**
 * The pi stream contract, for layers that run a one-off request (compaction).
 * Named here so a feature never imports pi itself: only the model adapter builds
 * a real one, and only the kernel hands one out.
 */
export type StreamFn = (model: any, context: any, options?: any) => Promise<AsyncIterable<{ type: string; partial?: unknown }>> | AsyncIterable<{ type: string; partial?: unknown }>;
export type StreamModel = { id: string; api: string; baseUrl: string };
export type StreamContext = { systemPrompt?: string; messages: readonly any[]; tools?: readonly any[] };
export type {
	AgentMessage,
	AgentTool,
	AfterToolCallContext,
	AfterToolCallResult,
	BeforeToolCallContext,
	BeforeToolCallResult,
} from "@earendil-works/pi-agent-core";
