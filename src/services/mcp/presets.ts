import type {MappedMcpTool} from './toolMapping';

export type McpConnectorKind =
  | 'github'
  | 'cloudflare-api'
  | 'cloudflare-docs'
  | 'custom';

export type McpAuthType = 'none' | 'bearer' | 'authorization-header';

export interface McpConnectorConfig {
  id: string;
  kind: McpConnectorKind;
  name: string;
  url: string;
  /** Stable prefix for advertised tool names, e.g. github__search_code. */
  toolPrefix: string;
  authType: McpAuthType;
  enabled: boolean;
  /** GitHub preset only: send X-MCP-Readonly. Defaults to true. */
  readOnly?: boolean;
  /** Cached tools/list result so enabled tools survive an app restart. */
  tools: MappedMcpTool[];
  /** Original MCP tool names the user has switched on. */
  selectedToolNames: string[];
  lastConnectedAt?: number;
}

export interface McpConnectorPreset {
  kind: Exclude<McpConnectorKind, 'custom'>;
  id: string;
  name: string;
  url: string;
  toolPrefix: string;
  authType: McpAuthType;
  readOnly?: boolean;
}

/**
 * Official remote MCP endpoints.
 *
 * GitHub: https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md
 * Cloudflare API + Docs:
 * https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/
 *
 * The Cloudflare API server is the account-level server (search/execute/docs/
 * whoami) and officially supports an API token as a Bearer credential. The
 * Docs server is public and needs no credential. Product-specific Cloudflare
 * servers are covered by the API server and mostly expect OAuth, so they are
 * left to custom connectors rather than preset with a token that may be
 * rejected for insufficient scope.
 */
export const MCP_CONNECTOR_PRESETS: McpConnectorPreset[] = [
  {
    kind: 'github',
    id: 'preset-github',
    name: 'GitHub',
    url: 'https://api.githubcopilot.com/mcp/',
    toolPrefix: 'github',
    authType: 'bearer',
    readOnly: true,
  },
  {
    kind: 'cloudflare-api',
    id: 'preset-cloudflare-api',
    name: 'Cloudflare API',
    url: 'https://mcp.cloudflare.com/mcp',
    toolPrefix: 'cloudflare',
    authType: 'bearer',
  },
  {
    kind: 'cloudflare-docs',
    id: 'preset-cloudflare-docs',
    name: 'Cloudflare Docs',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    toolPrefix: 'cloudflare_docs',
    authType: 'none',
  },
];

export const GITHUB_MCP_TOOLSETS =
  'context,repos,issues,pull_requests,actions,users';

export function presetConnectorConfig(
  preset: McpConnectorPreset,
): McpConnectorConfig {
  return {
    id: preset.id,
    kind: preset.kind,
    name: preset.name,
    url: preset.url,
    toolPrefix: preset.toolPrefix,
    authType: preset.authType,
    enabled: false,
    readOnly: preset.readOnly,
    tools: [],
    selectedToolNames: [],
  };
}

export function isPresetConnector(connector: McpConnectorConfig): boolean {
  return connector.kind !== 'custom';
}

/**
 * Headers for a connector. `secret` is the Keychain value: a raw token for
 * bearer presets, or the full Authorization header value for custom
 * connectors. The secret itself is never stored on the config object.
 */
export function connectorHeaders(
  connector: McpConnectorConfig,
  secret: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const trimmed = secret?.trim();
  if (trimmed) {
    headers.Authorization =
      connector.authType === 'bearer' ? `Bearer ${trimmed}` : trimmed;
  }
  if (connector.kind === 'github') {
    headers['X-MCP-Toolsets'] = GITHUB_MCP_TOOLSETS;
    if (connector.readOnly !== false) {
      headers['X-MCP-Readonly'] = 'true';
    }
  }
  return headers;
}

export function isValidMcpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'https:') {
      return true;
    }
    return (
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}
