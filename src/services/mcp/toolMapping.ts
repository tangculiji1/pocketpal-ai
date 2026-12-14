import type {ToolDefinition} from '../talents/types';
import type {McpCallToolResult, McpContentItem, McpTool} from './types';

export const MAX_MCP_TOOLS_PER_CONNECTOR = 40;
export const MAX_MCP_TOOLS_TOTAL = 48;
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_RESULT_CHARS = 24000;

/**
 * Tools a GitHub user is most likely to ask for first. The default GitHub
 * toolsets return more read tools than a small local model should carry, so
 * these win the default selection; everything else stays one switch away in
 * connector settings.
 */
const PREFERRED_TOOL_NAMES = [
  'get_me',
  'search_repositories',
  'get_file_contents',
  'search_code',
  'list_commits',
  'get_commit',
  'list_branches',
  'list_issues',
  'issue_read',
  'search_issues',
  'list_pull_requests',
  'pull_request_read',
  'search_pull_requests',
  'actions_list',
  'actions_get',
  'get_job_logs',
  'list_releases',
  'get_latest_release',
  'search_users',
  'get_teams',
  'list_repository_collaborators',
];

export function slugifyConnectorPrefix(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24)
    .replace(/_+$/g, '');
  return slug || 'connector';
}

function sanitizeToolName(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]/g, '_');
  return sanitized || 'tool';
}

function shortHash(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 33 + value.charCodeAt(i)) % 4294967296;
  }
  return hash.toString(36).slice(0, 6);
}

/**
 * Advertised function name for an MCP tool. Function names are capped at 64
 * characters by OpenAI-style APIs, and sanitising/truncating can collide, so
 * a short deterministic hash disambiguates whenever the plain form is not
 * already unique.
 */
export function advertisedToolName(
  connectorPrefix: string,
  toolName: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const prefix = slugifyConnectorPrefix(connectorPrefix);
  const plain = `${prefix}__${sanitizeToolName(toolName)}`;
  if (plain.length <= MAX_TOOL_NAME_LENGTH && !taken.has(plain)) {
    return plain;
  }
  const suffix = `_${shortHash(`${prefix}:${toolName}`)}`;
  const base = plain.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length);
  let candidate = `${base}${suffix}`;
  let counter = 2;
  while (taken.has(candidate)) {
    const extra = `_${counter}`;
    candidate = `${base.slice(
      0,
      MAX_TOOL_NAME_LENGTH - suffix.length - extra.length,
    )}${suffix}${extra}`;
    counter += 1;
  }
  return candidate;
}

export interface MappedMcpTool {
  /** Original MCP tool name, used in tools/call. */
  name: string;
  /** Prefixed function name advertised to the model. */
  advertisedName: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, any>;
  readOnly?: boolean;
  destructive?: boolean;
}

export function mapMcpTools(
  connectorPrefix: string,
  tools: McpTool[],
): MappedMcpTool[] {
  const taken = new Set<string>();
  return tools.map(tool => {
    const advertisedName = advertisedToolName(
      connectorPrefix,
      tool.name,
      taken,
    );
    taken.add(advertisedName);
    const schema =
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : {type: 'object', properties: {}};
    return {
      name: tool.name,
      advertisedName,
      title: tool.title ?? tool.annotations?.title,
      description: tool.description,
      inputSchema:
        schema.type === 'object'
          ? schema
          : {type: 'object', properties: {}, ...schema},
      readOnly: tool.annotations?.readOnlyHint,
      destructive: tool.annotations?.destructiveHint,
    };
  });
}

export function toToolDefinition(
  connectorName: string,
  tool: MappedMcpTool,
): ToolDefinition {
  return {
    type: 'function',
    function: {
      name: tool.advertisedName,
      description:
        tool.description?.trim() ||
        `${tool.title ?? tool.name} (${connectorName} connector)`,
      parameters: tool.inputSchema,
    },
  };
}

/**
 * Default tool selection after a successful tools/list.
 *
 * Read-only annotated tools are selected first (preferred GitHub tools ahead
 * of the rest). When a small server annotates nothing, all of its tools are
 * selected so simple custom connectors work out of the box; large
 * unannotated servers are capped. Write/destructive tools on annotated
 * servers (for example Cloudflare's execute) start unselected and can be
 * switched on explicitly.
 */
export function defaultSelectedToolNames(
  tools: MappedMcpTool[],
  options: {excludeToolNames?: readonly string[]; maxTools?: number} = {},
): string[] {
  const maxTools = Math.min(
    MAX_MCP_TOOLS_PER_CONNECTOR,
    options.maxTools ?? MAX_MCP_TOOLS_PER_CONNECTOR,
  );
  const excluded = new Set(options.excludeToolNames ?? []);
  tools = tools.filter(tool => !excluded.has(tool.name));
  const preferredRank = (tool: MappedMcpTool): number => {
    const index = PREFERRED_TOOL_NAMES.indexOf(tool.name);
    return index === -1 ? PREFERRED_TOOL_NAMES.length : index;
  };
  const byPreference = [...tools].sort(
    (a, b) => preferredRank(a) - preferredRank(b),
  );

  const readOnly = byPreference.filter(tool => tool.readOnly === true);
  if (readOnly.length > 0) {
    return readOnly.slice(0, maxTools).map(tool => tool.name);
  }
  const nonDestructive = byPreference.filter(tool => tool.destructive !== true);
  return nonDestructive.slice(0, Math.min(maxTools, 16)).map(tool => tool.name);
}

function formatContentItem(item: McpContentItem): string {
  switch (item.type) {
    case 'text':
      return item.text ?? '';
    case 'image':
      return `[Image returned by connector${
        item.mimeType ? `: ${item.mimeType}` : ''
      }]`;
    case 'audio':
      return `[Audio returned by connector${
        item.mimeType ? `: ${item.mimeType}` : ''
      }]`;
    case 'resource': {
      const resource = item.resource;
      if (resource?.text) {
        return resource.text;
      }
      return `[Resource returned by connector${
        resource?.uri ? `: ${resource.uri}` : ''
      }]`;
    }
    case 'resource_link':
      return [item.name, item.uri, item.description].filter(Boolean).join('\n');
    default: {
      try {
        return JSON.stringify(item);
      } catch {
        return `[${item.type} content returned by connector]`;
      }
    }
  }
}

export function formatMcpToolResult(result: McpCallToolResult): string {
  const parts = (result.content ?? [])
    .map(formatContentItem)
    .filter(part => part.trim().length > 0);

  if (result.structuredContent) {
    try {
      const structured = JSON.stringify(result.structuredContent, null, 2);
      if (structured && !parts.some(part => part.includes(structured))) {
        parts.push(structured);
      }
    } catch {
      // Structured content is best-effort; text content already captured.
    }
  }

  const text = parts.join('\n\n').trim() || 'Tool returned no content.';
  if (text.length <= MAX_RESULT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_RESULT_CHARS)}\n\n[Connector result truncated]`;
}
