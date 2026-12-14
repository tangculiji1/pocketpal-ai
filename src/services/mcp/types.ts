export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, any>;
  outputSchema?: Record<string, any>;
  annotations?: McpToolAnnotations;
}

export interface McpContentItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  description?: string;
  resource?: {
    uri?: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  };
  [key: string]: any;
}

export interface McpCallToolResult {
  content?: McpContentItem[];
  structuredContent?: Record<string, any>;
  isError?: boolean;
  [key: string]: any;
}

export interface McpServerInfo {
  name?: string;
  title?: string;
  version?: string;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities?: Record<string, any>;
  serverInfo?: McpServerInfo;
  instructions?: string;
}
