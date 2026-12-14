import {McpTalentEngine} from '../McpTalentEngine';
import {
  advertisedToolName,
  defaultSelectedToolNames,
  formatMcpToolResult,
  mapMcpTools,
  MAX_MCP_TOOLS_PER_CONNECTOR,
} from '../toolMapping';
import type {McpTool} from '../types';

const tool = (name: string, annotations?: McpTool['annotations']): McpTool => ({
  name,
  description: `${name} description`,
  inputSchema: {type: 'object', properties: {}},
  annotations,
});

describe('MCP tool mapping', () => {
  it('prefixes and sanitizes advertised names', () => {
    expect(advertisedToolName('github', 'search_code')).toBe(
      'github__search_code',
    );
    expect(advertisedToolName('Cloudflare Docs', 'search.docs')).toBe(
      'cloudflare_docs__search_docs',
    );
  });

  it('keeps long or colliding names unique and within 64 chars', () => {
    const taken = new Set<string>();
    const first = advertisedToolName('github', 'a'.repeat(80), taken);
    taken.add(first);
    const second = advertisedToolName('github', 'a'.repeat(79) + 'b', taken);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(second.length).toBeLessThanOrEqual(64);
    expect(second).not.toBe(first);
  });

  it('defaults to read-only tools and leaves write tools off', () => {
    const mapped = mapMcpTools('cloudflare', [
      tool('search', {readOnlyHint: true}),
      tool('execute', {readOnlyHint: false, destructiveHint: true}),
      tool('docs', {readOnlyHint: true}),
      tool('whoami', {readOnlyHint: true}),
    ]);
    expect(defaultSelectedToolNames(mapped)).toEqual([
      'search',
      'docs',
      'whoami',
    ]);
  });

  it('caps the default selection and prefers common GitHub tools', () => {
    const tools = [
      ...Array.from({length: 60}, (_, i) =>
        tool(`read_${i}`, {readOnlyHint: true}),
      ),
      tool('search_code', {readOnlyHint: true}),
      tool('get_file_contents', {readOnlyHint: true}),
    ];
    const selected = defaultSelectedToolNames(mapMcpTools('github', tools));
    expect(selected).toHaveLength(MAX_MCP_TOOLS_PER_CONNECTOR);
    expect(selected.slice(0, 2)).toEqual(['get_file_contents', 'search_code']);
    expect(
      defaultSelectedToolNames(mapMcpTools('github', tools), {maxTools: 24}),
    ).toHaveLength(24);
  });

  it('formats text, structured content and binary placeholders', () => {
    expect(
      formatMcpToolResult({
        content: [
          {type: 'text', text: 'hello'},
          {type: 'image', data: 'base64', mimeType: 'image/png'},
        ],
        structuredContent: {ok: true},
      }),
    ).toContain('hello');
    expect(
      formatMcpToolResult({
        content: [{type: 'image', data: 'base64', mimeType: 'image/png'}],
      }),
    ).toBe('[Image returned by connector: image/png]');
    expect(formatMcpToolResult({structuredContent: {ok: true}})).toContain(
      '"ok": true',
    );
  });

  it('truncates very large results', () => {
    const formatted = formatMcpToolResult({
      content: [{type: 'text', text: 'x'.repeat(30000)}],
    });
    expect(formatted.length).toBeLessThan(25000);
    expect(formatted).toContain('[Connector result truncated]');
  });

  it('exposes a tool through the talent channel with error results', async () => {
    const mapped = mapMcpTools('github', [tool('search_code')])[0];
    const engine = new McpTalentEngine(
      'preset-github',
      'GitHub',
      mapped,
      async () => ({
        isError: true,
        content: [{type: 'text', text: 'rate limited'}],
      }),
    );
    expect(engine.name).toBe('github__search_code');
    expect(engine.source).toBe('mcp:preset-github');
    expect(engine.toToolDefinition().function.name).toBe('github__search_code');
    await expect(engine.execute({q: 'x'})).resolves.toEqual({
      type: 'error',
      summary: 'rate limited',
      errorMessage: 'rate limited',
    });
  });
});
