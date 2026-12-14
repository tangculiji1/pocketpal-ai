import {McpClient} from '../McpClient';

interface CapturedRequest {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: any;
}

function response({
  status = 200,
  body = '',
  contentType = 'application/json',
  headers = {},
}: {
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
}): Response {
  const allHeaders = {'content-type': contentType, ...headers};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => allHeaders[name.toLowerCase()] ?? null,
    },
    text: async () => body,
  } as unknown as Response;
}

function jsonRpc(id: number, result: any): string {
  return JSON.stringify({jsonrpc: '2.0', id, result});
}

describe('McpClient', () => {
  it('initializes, sends the session id, paginates tools and parses SSE calls', async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      requests.push({
        url,
        method: init.method,
        headers: init.headers as Record<string, string>,
        body,
      });

      if (body?.method === 'initialize') {
        return response({
          headers: {'mcp-session-id': 'session-123'},
          body: jsonRpc(body.id, {
            protocolVersion: '2025-06-18',
            capabilities: {tools: {}},
            serverInfo: {name: 'test', version: '1'},
          }),
        });
      }
      if (body?.method === 'notifications/initialized') {
        return response({status: 202});
      }
      if (body?.method === 'tools/list' && !body.params?.cursor) {
        return response({
          body: jsonRpc(body.id, {
            tools: [{name: 'first', inputSchema: {type: 'object'}}],
            nextCursor: 'page-2',
          }),
        });
      }
      if (body?.method === 'tools/list') {
        return response({
          body: jsonRpc(body.id, {
            tools: [{name: 'second', inputSchema: {type: 'object'}}],
          }),
        });
      }
      if (body?.method === 'tools/call') {
        return response({
          contentType: 'text/event-stream',
          body:
            'event: message\n' +
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: {progress: 1},
            })}\n\n` +
            'event: message\n' +
            `data: ${jsonRpc(body.id, {
              content: [{type: 'text', text: 'done'}],
            })}\n\n`,
        });
      }
      throw new Error(`Unexpected request ${body?.method}`);
    });

    const client = new McpClient({
      url: 'https://example.com/mcp',
      headers: {Authorization: 'Bearer secret'},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.listTools()).resolves.toEqual([
      {name: 'first', inputSchema: {type: 'object'}},
      {name: 'second', inputSchema: {type: 'object'}},
    ]);
    await expect(client.callTool('first', {q: 'x'})).resolves.toEqual({
      content: [{type: 'text', text: 'done'}],
    });

    expect(requests.map(request => request.body.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/list',
      'tools/call',
    ]);
    expect(requests[0].headers.Authorization).toBe('Bearer secret');
    expect(requests[0].headers.Accept).toContain('text/event-stream');
    expect(requests[1].headers['Mcp-Session-Id']).toBe('session-123');
    expect(requests[4].headers['MCP-Protocol-Version']).toBe('2025-06-18');
    expect(requests[4].body.params).toEqual({
      name: 'first',
      arguments: {q: 'x'},
    });
  });

  it('passes through HTTP and JSON-RPC server error messages', async () => {
    const unauthorized = new McpClient({
      url: 'https://example.com/mcp',
      fetchImpl: (async () =>
        response({
          status: 401,
          body: JSON.stringify({error: {message: 'Bad token'}}),
        })) as unknown as typeof fetch,
    });
    await expect(unauthorized.listTools()).rejects.toThrow('Bad token');

    let call = 0;
    const rpcError = new McpClient({
      url: 'https://example.com/mcp',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        call += 1;
        const body = JSON.parse(String(init.body));
        if (body.method === 'initialize') {
          return response({
            body: jsonRpc(body.id, {protocolVersion: '2025-03-26'}),
          });
        }
        if (body.method === 'notifications/initialized') {
          return response({status: 202});
        }
        return response({
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            error: {code: -32000, message: 'Tool exploded'},
          }),
        });
      }) as unknown as typeof fetch,
    });
    await expect(rpcError.callTool('x', {})).rejects.toThrow('Tool exploded');
    expect(call).toBe(3);
  });

  it('re-initializes once when a stateful session expires', async () => {
    const methods: string[] = [];
    let initializeCount = 0;
    let listCount = 0;
    const client = new McpClient({
      url: 'https://example.com/mcp',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        methods.push(body.method);
        if (body.method === 'initialize') {
          initializeCount += 1;
          return response({
            headers: {'mcp-session-id': `session-${initializeCount}`},
            body: jsonRpc(body.id, {protocolVersion: '2025-06-18'}),
          });
        }
        if (body.method === 'notifications/initialized') {
          return response({status: 202});
        }
        listCount += 1;
        if (listCount === 1) {
          return response({status: 404, body: 'Session not found'});
        }
        return response({body: jsonRpc(body.id, {tools: []})});
      }) as unknown as typeof fetch,
    });

    await expect(client.listTools()).resolves.toEqual([]);
    expect(methods).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
  });
});
