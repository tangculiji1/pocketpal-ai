import {makeAutoObservable} from 'mobx';

import {
  MCP_CONNECTOR_PRESETS,
  presetConnectorConfig,
  type McpConnectorConfig,
} from '../../src/services/mcp/presets';
import type {McpConnectorStatus} from '../../src/store/McpConnectorStore';

class MockMcpConnectorStore {
  connectors: McpConnectorConfig[] = MCP_CONNECTOR_PRESETS.map(
    presetConnectorConfig,
  );
  statuses: Record<string, McpConnectorStatus> = {};

  private secrets: Record<string, string> = {};

  setSecret: jest.Mock;
  clearSecret: jest.Mock;
  setEnabled: jest.Mock;
  setReadOnly: jest.Mock;
  addCustomConnector: jest.Mock;
  updateCustomConnector: jest.Mock;
  removeConnector: jest.Mock;
  setToolSelected: jest.Mock;
  resetToolSelection: jest.Mock;
  testConnector: jest.Mock;

  constructor() {
    makeAutoObservable(this, {
      setSecret: false,
      clearSecret: false,
      setEnabled: false,
      setReadOnly: false,
      addCustomConnector: false,
      updateCustomConnector: false,
      removeConnector: false,
      setToolSelected: false,
      resetToolSelection: false,
      testConnector: false,
    } as any);

    this.setSecret = jest.fn(async (id: string, secret: string) => {
      this.secrets[id] = secret;
      return true;
    });
    this.clearSecret = jest.fn(async (id: string) => {
      delete this.secrets[id];
      return true;
    });
    this.setEnabled = jest.fn((id: string, enabled: boolean) => {
      const connector = this.getConnector(id);
      if (connector) {
        connector.enabled = enabled;
      }
    });
    this.setReadOnly = jest.fn((id: string, readOnly: boolean) => {
      const connector = this.getConnector(id);
      if (connector) {
        connector.readOnly = readOnly;
      }
    });
    this.addCustomConnector = jest.fn((name: string, url: string) => {
      const id = `custom-${this.connectors.length + 1}`;
      this.connectors.push({
        id,
        kind: 'custom',
        name,
        url,
        toolPrefix: 'custom',
        authType: 'authorization-header',
        enabled: false,
        tools: [],
        selectedToolNames: [],
      });
      return id;
    });
    this.updateCustomConnector = jest.fn(() => true);
    this.removeConnector = jest.fn(async (id: string) => {
      this.connectors = this.connectors.filter(c => c.id !== id);
    });
    this.setToolSelected = jest.fn(() => true);
    this.resetToolSelection = jest.fn();
    this.testConnector = jest.fn(async (id: string) => {
      const status: McpConnectorStatus = {state: 'connected', toolCount: 0};
      this.statuses[id] = status;
      return status;
    });
  }

  getConnector(id: string) {
    return this.connectors.find(connector => connector.id === id);
  }

  statusFor(id: string): McpConnectorStatus {
    return this.statuses[id] ?? {state: 'idle'};
  }

  hasSecret(id: string): boolean {
    return (this.secrets[id] ?? '').trim().length > 0;
  }

  getAdvertisedToolDefinitions() {
    return [];
  }
}

export const mockMcpConnectorStore = new MockMcpConnectorStore();
