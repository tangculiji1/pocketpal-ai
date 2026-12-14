import {fetchWithTimeout} from '../../api/http';
import type {McpCallToolResult, McpInitializeResult, McpTool} from './types';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

const DEFAULT_TIMEOUT_MS = 60000;
const MAX_TOOL_LIST_PAGES = 20;

export interface McpClientOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: any;
  error?: {
    code?: number;
    message?: string;
    data?: any;
  };
}

export class McpClientError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'McpClientError';
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessageFromBody(body: string): string | undefined {
  const trimmed = body.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        return parsed.error.message;
      }
      if (typeof parsed.error === 'string') {
        return parsed.error;
      }
      if (typeof parsed.message === 'string') {
        return parsed.message;
      }
      if (typeof parsed.error_description === 'string') {
        return parsed.error_description;
      }
    }
  } catch {
    // Plain-text error bodies are shown below, bounded to keep UI readable.
  }
  return trimmed.slice(0, 500);
}

function parseSseMessages(body: string): JsonRpcResponse[] {
  const messages: JsonRpcResponse[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
      .trim();
    if (!data || data === '[DONE]') {
      continue;
    }
    try {
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) {
        messages.push(...parsed.filter(isRecord));
      } else if (isRecord(parsed)) {
        messages.push(parsed);
      }
    } catch {
      // Ignore keep-alive / non-JSON SSE events. If no matching JSON-RPC
      // response is present, the caller reports that explicitly.
    }
  }
  return messages;
}

function parseResponseMessages(
  body: string,
  contentType: string,
): JsonRpcResponse[] {
  if (!body.trim()) {
    return [];
  }
  if (contentType.toLowerCase().includes('text/event-stream')) {
    return parseSseMessages(body);
  }
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) {
      return parsed.filter(isRecord);
    }
    return isRecord(parsed) ? [parsed] : [];
  } catch {
    // Some servers omit the SSE content type. Try SSE before giving up.
    const sse = parseSseMessages(body);
    if (sse.length > 0) {
      return sse;
    }
    throw new McpClientError('MCP server returned an invalid response');
  }
}

/**
 * Minimal Streamable HTTP MCP client.
 *
 * It intentionally advertises no client capabilities (no sampling, roots or
 * elicitation): SeeAi only needs tools/list and tools/call. A client instance
 * owns one negotiated session; callers cache it per connector configuration
 * and discard it when credentials or headers change.
 */
export class McpClient {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly fetchImpl?: typeof fetch;
  private nextId = 1;
  private sessionId: string | undefined;
  private protocolVersion = MCP_PROTOCOL_VERSION;
  private initializePromise: Promise<McpInitializeResult> | null = null;
  private initialized = false;

  constructor(options: McpClientOptions) {
    this.url = options.url;
    this.headers = {...options.headers};
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl;
  }

  async initialize(signal?: AbortSignal): Promise<McpInitializeResult> {
    if (this.initialized) {
      return {protocolVersion: this.protocolVersion};
    }
    if (!this.initializePromise) {
      this.initializePromise = this.doInitialize(signal).finally(() => {
        this.initializePromise = null;
      });
    }
    return this.initializePromise;
  }

  private async doInitialize(
    signal?: AbortSignal,
  ): Promise<McpInitializeResult> {
    const result = (await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: 'SeeAi',
          version: '1.25.1',
        },
      },
      signal,
      false,
    )) as McpInitializeResult;

    const negotiated = result?.protocolVersion;
    if (
      typeof negotiated !== 'string' ||
      !SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(
        negotiated as (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number],
      )
    ) {
      throw new McpClientError(
        `MCP server negotiated an unsupported protocol version: ${
          negotiated ?? 'unknown'
        }`,
      );
    }
    this.protocolVersion = negotiated;
    await this.notify('notifications/initialized', {}, signal);
    this.initialized = true;
    return result;
  }

  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    await this.initialize(signal);
    const tools: McpTool[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await this.request(
        'tools/list',
        cursor ? {cursor} : {},
        signal,
      );
      const pageTools = Array.isArray(result?.tools) ? result.tools : [];
      for (const tool of pageTools) {
        if (isRecord(tool) && typeof tool.name === 'string' && tool.name) {
          tools.push(tool as McpTool);
        }
      }
      cursor =
        typeof result?.nextCursor === 'string' && result.nextCursor
          ? result.nextCursor
          : undefined;
      if (!cursor) {
        break;
      }
    }
    return tools;
  }

  async callTool(
    name: string,
    args: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<McpCallToolResult> {
    await this.initialize(signal);
    const result = await this.request(
      'tools/call',
      {name, arguments: args ?? {}},
      signal,
    );
    return isRecord(result) ? (result as McpCallToolResult) : {content: []};
  }

  async close(): Promise<void> {
    if (!this.sessionId) {
      this.initialized = false;
      return;
    }
    const sessionId = this.sessionId;
    this.sessionId = undefined;
    this.initialized = false;
    try {
      await this.fetch(this.url, {
        method: 'DELETE',
        headers: this.buildHeaders(sessionId),
      });
    } catch {
      // Session termination is best-effort; the server may already have
      // expired it or may not support DELETE.
    }
  }

  private buildHeaders(sessionId = this.sessionId): Record<string, string> {
    return {
      ...this.headers,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion,
      ...(sessionId ? {'Mcp-Session-Id': sessionId} : {}),
    };
  }

  private async fetch(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (this.fetchImpl) {
      return this.fetchImpl(url, {...init, signal});
    }
    return fetchWithTimeout(url, init, {timeoutMs: this.timeoutMs, signal});
  }

  /**
   * Read a response body under the same timeout/abort umbrella as the fetch.
   * fetchWithTimeout only bounds time-to-headers; without this, a server
   * that stalls mid-body could hang a tool call indefinitely.
   */
  private async readBody(
    response: Response,
    signal?: AbortSignal,
  ): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        response.text(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new McpClientError('Connection timed out')),
            this.timeoutMs,
          );
          if (signal) {
            onAbort = () => {
              const error = new Error('Aborted');
              error.name = 'AbortError';
              reject(error);
            };
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener('abort', onAbort, {once: true});
            }
          }
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  private async notify(
    method: string,
    params: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<void> {
    const response = await this.fetch(
      this.url,
      {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({jsonrpc: '2.0', method, params}),
      },
      signal,
    );
    this.captureSessionId(response);
    const body = await this.readBody(response, signal);
    if (!response.ok) {
      throw new McpClientError(
        errorMessageFromBody(body) ?? `MCP server error (${response.status})`,
        response.status,
      );
    }
  }

  private async request(
    method: string,
    params: Record<string, any>,
    signal?: AbortSignal,
    retryExpiredSession = true,
  ): Promise<any> {
    const id = this.nextId;
    this.nextId += 1;

    const response = await this.fetch(
      this.url,
      {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
      },
      signal,
    );
    this.captureSessionId(response);
    const body = await this.readBody(response, signal);

    if (!response.ok) {
      // A 404 after initialization usually means the stateful session was
      // expired or routed to another instance. Re-initialize once.
      if (
        retryExpiredSession &&
        response.status === 404 &&
        this.sessionId &&
        method !== 'initialize'
      ) {
        this.sessionId = undefined;
        this.initialized = false;
        this.protocolVersion = MCP_PROTOCOL_VERSION;
        await this.initialize(signal);
        return this.request(method, params, signal, false);
      }
      throw new McpClientError(
        errorMessageFromBody(body) ?? `MCP server error (${response.status})`,
        response.status,
      );
    }

    const messages = parseResponseMessages(
      body,
      response.headers.get('content-type') ?? '',
    );
    const message = messages.find(item => item.id === id);
    if (!message) {
      throw new McpClientError(
        'MCP server did not return a response for the request',
      );
    }
    if (message.error) {
      const detail =
        typeof message.error.data === 'string' ? `: ${message.error.data}` : '';
      throw new McpClientError(
        `${message.error.message ?? 'MCP request failed'}${detail}`,
      );
    }
    return message.result;
  }

  private captureSessionId(response: Response): void {
    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId) {
      this.sessionId = sessionId;
    }
  }
}
