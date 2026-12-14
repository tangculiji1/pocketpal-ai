import {makeAutoObservable, runInAction} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {makePersistable} from 'mobx-persist-store';
import * as Keychain from 'react-native-keychain';

import {McpClient} from '../services/mcp/McpClient';
import {McpTalentEngine} from '../services/mcp/McpTalentEngine';
import {
  connectorHeaders,
  isPresetConnector,
  isValidMcpUrl,
  MCP_CONNECTOR_PRESETS,
  presetConnectorConfig,
  type McpConnectorConfig,
} from '../services/mcp/presets';
import {
  defaultSelectedToolNames,
  mapMcpTools,
  MAX_MCP_TOOLS_PER_CONNECTOR,
  MAX_MCP_TOOLS_TOTAL,
  slugifyConnectorPrefix,
  toToolDefinition,
  type MappedMcpTool,
} from '../services/mcp/toolMapping';
import type {McpCallToolResult} from '../services/mcp/types';
import {talentRegistry} from '../services/talents';
import type {ToolDefinition} from '../services/talents/types';

const keychainService = (id: string): string => `mcp-connector-${id}`;

export interface McpConnectorStatus {
  state: 'idle' | 'testing' | 'connected' | 'error';
  message?: string;
  toolCount?: number;
}

interface CachedClient {
  client: McpClient;
  fingerprint: string;
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeTools(value: unknown): MappedMcpTool[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (tool): tool is MappedMcpTool =>
      isRecord(tool) &&
      typeof tool.name === 'string' &&
      typeof tool.advertisedName === 'string' &&
      isRecord(tool.inputSchema),
  );
}

function sanitizeStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * MCP connector configuration and runtime.
 *
 * Non-secret configuration (including the cached tools/list result and the
 * user's tool selection) persists in AsyncStorage, mirroring ServerStore.
 * Tokens / Authorization header values live only in the Keychain and an
 * in-memory mirror, mirroring SearchProviderStore. Enabled, selected tools
 * are registered into the shared talentRegistry so every model channel
 * (local, Chat Completions, Responses) dispatches them the same way.
 */
class McpConnectorStore {
  connectors: McpConnectorConfig[] = MCP_CONNECTOR_PRESETS.map(
    presetConnectorConfig,
  );
  statuses: Record<string, McpConnectorStatus> = {};

  /** In-memory mirror of Keychain secrets; never persisted. */
  secretValues: Record<string, string> = {};

  private secretsLoaded = new Set<string>();
  private clients = new Map<string, CachedClient>();
  private registeredNames = new Set<string>();

  constructor() {
    makeAutoObservable(this, {
      // Runtime caches, not UI state.
      secretsLoaded: false,
      clients: false,
      registeredNames: false,
    } as any);

    makePersistable(this, {
      name: 'McpConnectorStore',
      properties: ['connectors'],
      storage: AsyncStorage,
    }).then(() => this.afterHydration());
  }

  private async afterHydration(): Promise<void> {
    runInAction(() => {
      this.connectors = this.normalizeConnectors(this.connectors);
    });
    await Promise.all(
      this.connectors.map(connector => this.loadSecret(connector.id)),
    );
    this.syncRegistry();
    // Refresh enabled connectors in the background so cached tools do not
    // go stale; failures land in per-connector status, not as exceptions.
    this.refreshEnabledConnectors().catch(() => undefined);
  }

  /**
   * Persisted state is untyped. Presets always exist with their official
   * endpoint/auth shape (user state such as enabled/tools/selection is
   * preserved); custom connectors are validated field by field.
   */
  private normalizeConnectors(value: unknown): McpConnectorConfig[] {
    const stored = Array.isArray(value) ? value.filter(isRecord) : [];
    const byId = new Map(stored.map(item => [item.id, item]));
    const normalized: McpConnectorConfig[] = [];

    for (const preset of MCP_CONNECTOR_PRESETS) {
      const base = presetConnectorConfig(preset);
      const saved = byId.get(preset.id);
      normalized.push({
        ...base,
        enabled: saved?.enabled === true,
        readOnly:
          preset.kind === 'github' ? saved?.readOnly !== false : base.readOnly,
        tools: sanitizeTools(saved?.tools),
        selectedToolNames: sanitizeStringArray(saved?.selectedToolNames),
        lastConnectedAt:
          typeof saved?.lastConnectedAt === 'number'
            ? saved.lastConnectedAt
            : undefined,
      });
    }

    const usedPrefixes = new Set(normalized.map(c => c.toolPrefix));
    for (const saved of stored) {
      if (
        saved.kind !== 'custom' ||
        typeof saved.id !== 'string' ||
        typeof saved.name !== 'string' ||
        typeof saved.url !== 'string' ||
        !isValidMcpUrl(saved.url)
      ) {
        continue;
      }
      let prefix =
        typeof saved.toolPrefix === 'string' && saved.toolPrefix
          ? slugifyConnectorPrefix(saved.toolPrefix)
          : slugifyConnectorPrefix(saved.name);
      if (usedPrefixes.has(prefix)) {
        prefix = `${prefix}_${normalized.length + 1}`;
      }
      usedPrefixes.add(prefix);
      normalized.push({
        id: saved.id,
        kind: 'custom',
        name: saved.name,
        url: saved.url,
        toolPrefix: prefix,
        authType:
          saved.authType === 'authorization-header'
            ? 'authorization-header'
            : 'none',
        enabled: saved.enabled === true,
        tools: sanitizeTools(saved.tools),
        selectedToolNames: sanitizeStringArray(saved.selectedToolNames),
        lastConnectedAt:
          typeof saved.lastConnectedAt === 'number'
            ? saved.lastConnectedAt
            : undefined,
      });
    }
    return normalized;
  }

  getConnector(id: string): McpConnectorConfig | undefined {
    return this.connectors.find(connector => connector.id === id);
  }

  statusFor(id: string): McpConnectorStatus {
    return this.statuses[id] ?? {state: 'idle'};
  }

  hasSecret(id: string): boolean {
    return (this.secretValues[id] ?? '').trim().length > 0;
  }

  private async loadSecret(id: string): Promise<void> {
    if (this.secretsLoaded.has(id)) {
      return;
    }
    try {
      const credentials = await Keychain.getGenericPassword({
        service: keychainService(id),
      });
      runInAction(() => {
        if (credentials) {
          this.secretValues[id] = credentials.password;
        }
        this.secretsLoaded.add(id);
      });
    } catch (error) {
      console.error('Failed to load MCP connector secret:', error);
      runInAction(() => {
        this.secretsLoaded.add(id);
      });
    }
  }

  async setSecret(id: string, secret: string): Promise<boolean> {
    const trimmed = secret.trim();
    if (!trimmed) {
      return false;
    }
    try {
      await Keychain.setGenericPassword(id, trimmed, {
        service: keychainService(id),
      });
    } catch (error) {
      console.error('Failed to save MCP connector secret:', error);
      return false;
    }
    runInAction(() => {
      this.secretValues[id] = trimmed;
      this.secretsLoaded.add(id);
    });
    this.invalidateClient(id);
    if (this.getConnector(id)?.enabled) {
      this.testConnector(id).catch(() => undefined);
    }
    return true;
  }

  async clearSecret(id: string): Promise<boolean> {
    try {
      await Keychain.resetGenericPassword({service: keychainService(id)});
    } catch (error) {
      console.error('Failed to clear MCP connector secret:', error);
      return false;
    }
    runInAction(() => {
      delete this.secretValues[id];
      this.secretsLoaded.add(id);
    });
    this.invalidateClient(id);
    if (this.getConnector(id)?.enabled) {
      // Re-prove the connector without the cleared credential. This keeps
      // optional-token connectors (Context7) working anonymously and turns
      // required-token connectors to an explicit error instead of stale OK.
      this.testConnector(id).catch(() => undefined);
    }
    return true;
  }

  setEnabled(id: string, enabled: boolean): void {
    const connector = this.getConnector(id);
    if (!connector) {
      return;
    }
    runInAction(() => {
      connector.enabled = enabled;
      if (!enabled) {
        this.statuses[id] = {state: 'idle'};
      }
    });
    this.syncRegistry();
    if (enabled) {
      this.testConnector(id).catch(() => undefined);
    }
  }

  setReadOnly(id: string, readOnly: boolean): void {
    const connector = this.getConnector(id);
    if (!connector || connector.kind !== 'github') {
      return;
    }
    runInAction(() => {
      connector.readOnly = readOnly;
      // The available tool set changes with the header; drop the cache so
      // write tools cannot linger after switching back to read-only.
      connector.tools = [];
      connector.selectedToolNames = [];
    });
    this.invalidateClient(id);
    this.syncRegistry();
    if (connector.enabled) {
      this.testConnector(id).catch(() => undefined);
    }
  }

  addCustomConnector(name: string, url: string): string | null {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !isValidMcpUrl(trimmedUrl)) {
      return null;
    }
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const usedPrefixes = new Set(this.connectors.map(c => c.toolPrefix));
    let prefix = slugifyConnectorPrefix(trimmedName);
    if (usedPrefixes.has(prefix)) {
      prefix = `${prefix}_${this.connectors.length + 1}`;
    }
    runInAction(() => {
      this.connectors.push({
        id,
        kind: 'custom',
        name: trimmedName,
        url: trimmedUrl,
        toolPrefix: prefix,
        authType: 'authorization-header',
        enabled: false,
        tools: [],
        selectedToolNames: [],
      });
      this.secretsLoaded.add(id);
    });
    return id;
  }

  updateCustomConnector(
    id: string,
    updates: {name?: string; url?: string},
  ): boolean {
    const connector = this.getConnector(id);
    if (!connector || isPresetConnector(connector)) {
      return false;
    }
    const name = updates.name?.trim();
    const url = updates.url?.trim();
    if ((name !== undefined && !name) || (url && !isValidMcpUrl(url))) {
      return false;
    }
    const urlChanged = !!url && url !== connector.url;
    runInAction(() => {
      if (name) {
        connector.name = name;
      }
      if (url) {
        connector.url = url;
      }
      if (urlChanged) {
        connector.tools = [];
        connector.selectedToolNames = [];
        delete this.statuses[id];
      }
    });
    if (urlChanged) {
      this.invalidateClient(id);
      this.syncRegistry();
      if (connector.enabled) {
        this.testConnector(id).catch(() => undefined);
      }
    }
    return true;
  }

  async removeConnector(id: string): Promise<void> {
    const connector = this.getConnector(id);
    if (!connector || isPresetConnector(connector)) {
      return;
    }
    runInAction(() => {
      this.connectors = this.connectors.filter(c => c.id !== id);
      delete this.statuses[id];
      delete this.secretValues[id];
    });
    this.invalidateClient(id);
    this.syncRegistry();
    try {
      await Keychain.resetGenericPassword({service: keychainService(id)});
    } catch (error) {
      console.error('Failed to remove MCP connector secret:', error);
    }
  }

  setToolSelected(id: string, toolName: string, selected: boolean): boolean {
    const connector = this.getConnector(id);
    if (!connector) {
      return false;
    }
    if (
      selected &&
      !connector.selectedToolNames.includes(toolName) &&
      connector.selectedToolNames.length >= MAX_MCP_TOOLS_PER_CONNECTOR
    ) {
      return false;
    }
    runInAction(() => {
      connector.selectedToolNames = selected
        ? [...new Set([...connector.selectedToolNames, toolName])]
        : connector.selectedToolNames.filter(name => name !== toolName);
    });
    this.syncRegistry();
    return true;
  }

  private defaultSelection(
    connector: McpConnectorConfig,
    tools: MappedMcpTool[],
  ): string[] {
    return defaultSelectedToolNames(tools, {
      // Cloudflare's execute can perform arbitrary API writes within the
      // token's permissions. Never select it by default, even if a future
      // server version omits read-only/destructive annotations.
      excludeToolNames:
        connector.kind === 'cloudflare-api' ? ['execute'] : undefined,
      // GitHub exposes far more read tools than the other presets. Cap its
      // defaults so enabling every preset still leaves room under the total
      // cap for Cloudflare, DeepWiki and Context7 tools.
      maxTools: connector.kind === 'github' ? 24 : undefined,
    });
  }

  resetToolSelection(id: string): void {
    const connector = this.getConnector(id);
    if (!connector) {
      return;
    }
    runInAction(() => {
      connector.selectedToolNames = this.defaultSelection(
        connector,
        connector.tools,
      );
    });
    this.syncRegistry();
  }

  async refreshEnabledConnectors(): Promise<void> {
    await Promise.allSettled(
      this.connectors
        .filter(connector => connector.enabled)
        .map(connector => this.testConnector(connector.id)),
    );
  }

  /**
   * Connect (fresh session), list tools, cache them and reconcile the
   * selection. Returns the status so UI can show the outcome inline.
   */
  async testConnector(id: string): Promise<McpConnectorStatus> {
    const connector = this.getConnector(id);
    if (!connector) {
      return {state: 'error', message: 'Connector not found'};
    }
    await this.loadSecret(id);

    if (!isValidMcpUrl(connector.url)) {
      return this.setStatus(id, {
        state: 'error',
        message: 'Invalid MCP server URL',
      });
    }
    if (connector.authType === 'bearer' && !this.hasSecret(id)) {
      return this.setStatus(id, {
        state: 'error',
        message: 'Token required',
      });
    }

    this.setStatus(id, {state: 'testing'});
    // A test must prove the current credentials work, not reuse a session
    // negotiated before they changed.
    this.invalidateClient(id);
    try {
      const client = this.clientFor(connector);
      const listed = await client.listTools();
      const mapped = mapMcpTools(connector.toolPrefix, listed);
      runInAction(() => {
        const hadTools = connector.tools.length > 0;
        const available = new Set(mapped.map(tool => tool.name));
        connector.tools = mapped;
        connector.selectedToolNames = hadTools
          ? connector.selectedToolNames.filter(name => available.has(name))
          : this.defaultSelection(connector, mapped);
        connector.lastConnectedAt = Date.now();
      });
      this.syncRegistry();
      return this.setStatus(id, {
        state: 'connected',
        toolCount: mapped.length,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Connection failed';
      return this.setStatus(id, {state: 'error', message});
    }
  }

  async callTool(
    connectorId: string,
    toolName: string,
    args: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<McpCallToolResult> {
    const connector = this.getConnector(connectorId);
    if (!connector) {
      throw new Error('Connector not found');
    }
    await this.loadSecret(connectorId);
    const client = this.clientFor(connector);
    return client.callTool(toolName, args, signal);
  }

  /**
   * Tool definitions advertised to the model for this chat: enabled
   * connectors' selected tools, capped so connector schemas cannot crowd
   * out a small local model's context.
   */
  getAdvertisedToolDefinitions(): ToolDefinition[] {
    this.syncRegistry();
    const definitions: ToolDefinition[] = [];
    for (const connector of this.connectors) {
      if (!connector.enabled) {
        continue;
      }
      const selected = new Set(connector.selectedToolNames);
      for (const tool of connector.tools) {
        if (!selected.has(tool.name)) {
          continue;
        }
        if (definitions.length >= MAX_MCP_TOOLS_TOTAL) {
          return definitions;
        }
        definitions.push(toToolDefinition(connector.name, tool));
      }
    }
    return definitions;
  }

  private setStatus(
    id: string,
    status: McpConnectorStatus,
  ): McpConnectorStatus {
    runInAction(() => {
      this.statuses[id] = status;
    });
    return status;
  }

  private clientFor(connector: McpConnectorConfig): McpClient {
    const headers = connectorHeaders(
      connector,
      this.secretValues[connector.id],
    );
    const fingerprint = JSON.stringify({url: connector.url, headers});
    const cached = this.clients.get(connector.id);
    if (cached && cached.fingerprint === fingerprint) {
      return cached.client;
    }
    if (cached) {
      cached.client.close().catch(() => undefined);
    }
    const client = new McpClient({url: connector.url, headers});
    this.clients.set(connector.id, {client, fingerprint});
    return client;
  }

  private invalidateClient(id: string): void {
    const cached = this.clients.get(id);
    if (cached) {
      this.clients.delete(id);
      cached.client.close().catch(() => undefined);
    }
  }

  /**
   * Register exactly the advertised set (enabled + selected + total cap)
   * into the shared talent registry, unregistering anything stale.
   */
  private syncRegistry(): void {
    const desired = new Map<string, McpTalentEngine>();
    for (const connector of this.connectors) {
      if (!connector.enabled) {
        continue;
      }
      const selected = new Set(connector.selectedToolNames);
      for (const tool of connector.tools) {
        if (!selected.has(tool.name)) {
          continue;
        }
        if (desired.size >= MAX_MCP_TOOLS_TOTAL) {
          break;
        }
        desired.set(
          tool.advertisedName,
          new McpTalentEngine(
            connector.id,
            connector.name,
            tool,
            (connectorId, toolName, args, signal) =>
              this.callTool(connectorId, toolName, args, signal),
          ),
        );
      }
      if (desired.size >= MAX_MCP_TOOLS_TOTAL) {
        break;
      }
    }

    for (const name of this.registeredNames) {
      if (!desired.has(name)) {
        talentRegistry.unregister(name);
      }
    }
    for (const engine of desired.values()) {
      talentRegistry.register(engine);
    }
    this.registeredNames = new Set(desired.keys());
  }
}

export const mcpConnectorStore = new McpConnectorStore();
export {McpConnectorStore};
