import * as Keychain from 'react-native-keychain';
import {makePersistable} from 'mobx-persist-store';

import {talentRegistry} from '../../services/talents';
import {McpConnectorStore} from '../McpConnectorStore';

const mockListTools = jest.fn();
const mockCallTool = jest.fn();
const mockClientOptions: any[] = [];

jest.mock('../../services/mcp/McpClient', () => ({
  McpClient: jest.fn().mockImplementation((options: any) => {
    mockClientOptions.push(options);
    return {
      listTools: mockListTools,
      callTool: mockCallTool,
      close: jest.fn(async () => undefined),
    };
  }),
}));

const persistMock = makePersistable as jest.Mock;
const setMock = Keychain.setGenericPassword as jest.Mock;
const getMock = Keychain.getGenericPassword as jest.Mock;
const resetMock = Keychain.resetGenericPassword as jest.Mock;
const flush = () => new Promise(resolve => setImmediate(resolve));

describe('McpConnectorStore', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClientOptions.length = 0;
    getMock.mockResolvedValue(false);
    setMock.mockResolvedValue('ok');
    resetMock.mockResolvedValue(null);
    mockListTools.mockResolvedValue([
      {
        name: 'search_code',
        description: 'Search code',
        inputSchema: {type: 'object', properties: {q: {type: 'string'}}},
        annotations: {readOnlyHint: true},
      },
      {
        name: 'create_issue',
        description: 'Create issue',
        inputSchema: {type: 'object', properties: {}},
        annotations: {readOnlyHint: false},
      },
    ]);
    mockCallTool.mockResolvedValue({
      content: [{type: 'text', text: 'result'}],
    });
    talentRegistry.reset();
  });

  afterEach(() => {
    talentRegistry.reset();
  });

  const newStore = async () => {
    const store = new McpConnectorStore();
    await flush();
    await flush();
    return store;
  };

  it('ships GitHub, Cloudflare, DeepWiki and Context7 presets and persists no secrets', async () => {
    const store = await newStore();
    expect(store.connectors.map(c => c.id)).toEqual([
      'preset-github',
      'preset-cloudflare-api',
      'preset-cloudflare-docs',
      'preset-deepwiki',
      'preset-context7',
    ]);
    expect(store.getConnector('preset-github')?.url).toBe(
      'https://api.githubcopilot.com/mcp/',
    );
    expect(store.getConnector('preset-cloudflare-api')?.url).toBe(
      'https://mcp.cloudflare.com/mcp',
    );
    expect(store.getConnector('preset-cloudflare-docs')?.authType).toBe('none');
    expect(store.getConnector('preset-deepwiki')).toMatchObject({
      url: 'https://mcp.deepwiki.com/mcp',
      authType: 'none',
    });
    expect(store.getConnector('preset-context7')).toMatchObject({
      url: 'https://mcp.context7.com/mcp',
      authType: 'optional-bearer',
    });

    const config = persistMock.mock.calls.at(-1)[1];
    expect(config.properties).toEqual(['connectors']);
  });

  it('stores the GitHub token in Keychain and registers read-only tools', async () => {
    const store = await newStore();
    await store.setSecret('preset-github', 'ghp_secret');
    expect(setMock).toHaveBeenCalledWith('preset-github', 'ghp_secret', {
      service: 'mcp-connector-preset-github',
    });
    expect(JSON.stringify(store.connectors)).not.toContain('ghp_secret');

    store.setEnabled('preset-github', true);
    await flush();
    await flush();

    const github = store.getConnector('preset-github')!;
    expect(github.tools.map(tool => tool.name)).toEqual([
      'search_code',
      'create_issue',
    ]);
    expect(github.selectedToolNames).toEqual(['search_code']);
    expect(store.statusFor('preset-github')).toEqual({
      state: 'connected',
      toolCount: 2,
    });
    expect(talentRegistry.has('github__search_code')).toBe(true);
    expect(talentRegistry.has('github__create_issue')).toBe(false);
    expect(
      store.getAdvertisedToolDefinitions().map(tool => tool.function.name),
    ).toEqual(['github__search_code']);

    const options = mockClientOptions.at(-1);
    expect(options.headers.Authorization).toBe('Bearer ghp_secret');
    expect(options.headers['X-MCP-Readonly']).toBe('true');
    expect(options.headers['X-MCP-Toolsets']).toContain('actions');

    store.setEnabled('preset-github', false);
    expect(talentRegistry.has('github__search_code')).toBe(false);
    expect(store.getAdvertisedToolDefinitions()).toEqual([]);
  });

  it('requires a token before testing a bearer preset', async () => {
    const store = await newStore();
    await expect(store.testConnector('preset-cloudflare-api')).resolves.toEqual(
      {state: 'error', message: 'Token required'},
    );
    expect(mockListTools).not.toHaveBeenCalled();
  });

  it('tests DeepWiki and Context7 without a token, and sends a Context7 key when set', async () => {
    const store = await newStore();

    await expect(store.testConnector('preset-deepwiki')).resolves.toEqual({
      state: 'connected',
      toolCount: 2,
    });
    expect(mockClientOptions.at(-1).headers.Authorization).toBeUndefined();

    await expect(store.testConnector('preset-context7')).resolves.toEqual({
      state: 'connected',
      toolCount: 2,
    });
    expect(mockClientOptions.at(-1).headers.Authorization).toBeUndefined();

    await store.setSecret('preset-context7', 'ctx7sk-test');
    await store.testConnector('preset-context7');
    expect(mockClientOptions.at(-1).headers.Authorization).toBe(
      'Bearer ctx7sk-test',
    );
    expect(JSON.stringify(store.connectors)).not.toContain('ctx7sk-test');
  });

  it('never selects Cloudflare execute by default', async () => {
    const store = await newStore();
    mockListTools.mockResolvedValueOnce([
      {
        name: 'search',
        inputSchema: {type: 'object', properties: {}},
      },
      {
        name: 'execute',
        inputSchema: {type: 'object', properties: {}},
      },
    ]);
    await store.setSecret('preset-cloudflare-api', 'cf-token');
    await store.testConnector('preset-cloudflare-api');
    expect(
      store.getConnector('preset-cloudflare-api')?.selectedToolNames,
    ).toEqual(['search']);
  });

  it('adds, enables and removes a custom connector', async () => {
    const store = await newStore();
    const id = store.addCustomConnector(
      'My Server',
      'https://mcp.example.com/mcp',
    );
    expect(id).toBeTruthy();
    await store.setSecret(id!, 'Bearer custom-secret');
    store.setEnabled(id!, true);
    await flush();
    await flush();

    expect(store.getConnector(id!)?.toolPrefix).toBe('my_server');
    expect(talentRegistry.has('my_server__search_code')).toBe(true);
    expect(mockClientOptions.at(-1).headers.Authorization).toBe(
      'Bearer custom-secret',
    );

    await store.removeConnector(id!);
    expect(store.getConnector(id!)).toBeUndefined();
    expect(talentRegistry.has('my_server__search_code')).toBe(false);
    expect(resetMock).toHaveBeenCalledWith({
      service: `mcp-connector-${id}`,
    });
  });

  it('rejects non-https custom URLs except localhost', async () => {
    const store = await newStore();
    expect(
      store.addCustomConnector('Bad', 'http://example.com/mcp'),
    ).toBeNull();
    expect(
      store.addCustomConnector('Local', 'http://localhost:8080/mcp'),
    ).toBeTruthy();
  });
});
