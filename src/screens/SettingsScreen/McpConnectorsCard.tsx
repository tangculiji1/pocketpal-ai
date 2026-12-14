import React, {useContext, useState} from 'react';
import {Alert, View} from 'react-native';

import {observer} from 'mobx-react-lite';
import {
  ActivityIndicator,
  Button,
  Card,
  List,
  Switch,
  Text,
} from 'react-native-paper';

import {Divider, TextInput} from '../../components';
import {useTheme} from '../../hooks';
import {t} from '../../locales';
import type {Translations} from '../../locales/types';
import {
  isPresetConnector,
  isValidMcpUrl,
  type McpConnectorConfig,
} from '../../services/mcp/presets';
import {MAX_MCP_TOOLS_PER_CONNECTOR} from '../../services/mcp/toolMapping';
import {mcpConnectorStore} from '../../store';
import {L10nContext} from '../../utils';

import {createStyles} from './styles';

type Copy = Translations['settings']['mcpConnectors'];
type Styles = ReturnType<typeof createStyles>;

function connectorDescription(connector: McpConnectorConfig, copy: Copy) {
  switch (connector.kind) {
    case 'github':
      return copy.githubDescription;
    case 'cloudflare-api':
      return copy.cloudflareApiDescription;
    case 'cloudflare-docs':
      return copy.cloudflareDocsDescription;
    case 'deepwiki':
      return copy.deepWikiDescription;
    case 'context7':
      return copy.context7Description;
    default:
      return copy.customDescription;
  }
}

const ConnectorRow: React.FC<{
  connector: McpConnectorConfig;
  copy: Copy;
  styles: Styles;
}> = observer(({connector, copy, styles}) => {
  const store = mcpConnectorStore;
  const status = store.statusFor(connector.id);
  const [secretDraft, setSecretDraft] = useState('');
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [showToolLimit, setShowToolLimit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(connector.name);
  const [urlDraft, setUrlDraft] = useState(connector.url);
  const [editError, setEditError] = useState<string | null>(null);

  const isCustom = !isPresetConnector(connector);
  const needsSecret = connector.authType !== 'none';
  const isBearer =
    connector.authType === 'bearer' || connector.authType === 'optional-bearer';
  const secretOptional = connector.authType === 'optional-bearer';
  const hasSecret = store.hasSecret(connector.id);
  const testing = status.state === 'testing';

  const statusText =
    status.state === 'testing'
      ? copy.testing
      : status.state === 'error'
        ? (status.message ?? copy.notConnected)
        : status.state === 'connected' || connector.tools.length > 0
          ? t(copy.connected, {
              count: status.toolCount ?? connector.tools.length,
            })
          : copy.notConnected;

  const saveSecret = async () => {
    if (!secretDraft.trim()) {
      return;
    }
    const saved = await store.setSecret(connector.id, secretDraft);
    if (saved) {
      setSecretDraft('');
      if (!connector.enabled) {
        store.testConnector(connector.id).catch(() => undefined);
      }
    }
  };

  const test = async () => {
    if (secretDraft.trim()) {
      await saveSecret();
      return;
    }
    store.testConnector(connector.id).catch(() => undefined);
  };

  const saveCustom = async () => {
    if (!nameDraft.trim()) {
      setEditError(copy.nameRequired);
      return;
    }
    if (!isValidMcpUrl(urlDraft)) {
      setEditError(copy.invalidUrl);
      return;
    }
    setEditError(null);
    store.updateCustomConnector(connector.id, {
      name: nameDraft,
      url: urlDraft,
    });
    if (secretDraft.trim()) {
      await store.setSecret(connector.id, secretDraft);
      setSecretDraft('');
    }
    setEditing(false);
  };

  const confirmDelete = () => {
    Alert.alert(
      copy.deleteTitle,
      t(copy.deleteMessage, {name: connector.name}),
      [
        {text: copy.cancel, style: 'cancel'},
        {
          text: copy.delete,
          style: 'destructive',
          onPress: () => {
            store.removeConnector(connector.id).catch(() => undefined);
          },
        },
      ],
    );
  };

  return (
    <View
      style={styles.connectorSection}
      testID={`mcp-connector-${connector.id}`}>
      <View style={styles.switchContainer}>
        <View style={styles.textContainer}>
          <Text variant="titleMedium" style={styles.textLabel}>
            {connector.name}
          </Text>
          <Text variant="labelSmall" style={styles.textDescription}>
            {connectorDescription(connector, copy)}
          </Text>
          <Text variant="labelSmall" style={styles.textDescription} selectable>
            {connector.url}
          </Text>
          <Text
            variant="labelSmall"
            style={
              status.state === 'error'
                ? styles.errorText
                : styles.textDescription
            }
            testID={`mcp-connector-status-${connector.id}`}>
            {statusText}
          </Text>
        </View>
        <Switch
          testID={`mcp-connector-switch-${connector.id}`}
          value={connector.enabled}
          accessibilityLabel={`${connector.name} ${copy.enabled}`}
          onValueChange={value => store.setEnabled(connector.id, value)}
        />
      </View>

      {connector.kind === 'github' && (
        <View style={styles.switchContainer}>
          <View style={styles.textContainer}>
            <Text variant="bodyMedium" style={styles.textLabel}>
              {copy.readOnly}
            </Text>
            <Text variant="labelSmall" style={styles.textDescription}>
              {copy.readOnlyDescription}
            </Text>
          </View>
          <Switch
            testID="mcp-github-readonly-switch"
            value={connector.readOnly !== false}
            onValueChange={value => store.setReadOnly(connector.id, value)}
          />
        </View>
      )}

      {needsSecret && (
        <>
          <Text variant="labelSmall" style={styles.textDescription}>
            {isBearer
              ? hasSecret
                ? copy.tokenSet
                : secretOptional
                  ? copy.tokenNotSetOptional
                  : copy.tokenNotSet
              : hasSecret
                ? copy.authorizationSet
                : copy.authorizationNotSet}
          </Text>
          <TextInput
            testID={`mcp-connector-secret-${connector.id}`}
            label={isBearer ? copy.token : copy.authorizationHeader}
            value={secretDraft}
            onChangeText={setSecretDraft}
            placeholder={
              isBearer ? copy.tokenPlaceholder : copy.authorizationPlaceholder
            }
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
          />
          <View style={styles.connectorButtonRow}>
            {!!secretDraft.trim() && (
              <Button mode="contained" compact onPress={saveSecret}>
                {copy.saveToken}
              </Button>
            )}
            {hasSecret && (
              <Button
                mode="text"
                compact
                onPress={() => {
                  store.clearSecret(connector.id).catch(() => undefined);
                }}>
                {copy.clearToken}
              </Button>
            )}
          </View>
        </>
      )}

      <View style={styles.connectorButtonRow}>
        <Button
          testID={`mcp-connector-test-${connector.id}`}
          mode="outlined"
          compact
          disabled={testing}
          onPress={test}>
          {copy.testConnection}
        </Button>
        {testing && <ActivityIndicator size="small" />}
        {isCustom && !editing && (
          <Button
            mode="text"
            compact
            onPress={() => {
              setNameDraft(connector.name);
              setUrlDraft(connector.url);
              setEditing(true);
            }}>
            {copy.edit}
          </Button>
        )}
        {isCustom && (
          <Button mode="text" compact onPress={confirmDelete}>
            {copy.delete}
          </Button>
        )}
      </View>

      {isCustom && editing && (
        <View>
          <TextInput
            label={copy.customName}
            value={nameDraft}
            onChangeText={setNameDraft}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextInput
            label={copy.customUrl}
            value={urlDraft}
            onChangeText={setUrlDraft}
            placeholder={copy.customUrlPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
          />
          {!!editError && <Text style={styles.errorText}>{editError}</Text>}
          <View style={styles.connectorButtonRow}>
            <Button mode="contained" compact onPress={saveCustom}>
              {copy.save}
            </Button>
            <Button mode="text" compact onPress={() => setEditing(false)}>
              {copy.cancel}
            </Button>
          </View>
        </View>
      )}

      {connector.tools.length > 0 && (
        <List.Accordion
          testID={`mcp-connector-tools-${connector.id}`}
          title={t(copy.tools, {
            selected: connector.selectedToolNames.length,
            total: connector.tools.length,
          })}
          titleStyle={styles.accordionTitle}
          expanded={toolsExpanded}
          onPress={() => setToolsExpanded(!toolsExpanded)}>
          <Text variant="labelSmall" style={styles.textDescription}>
            {copy.toolsHint}
          </Text>
          {showToolLimit && (
            <Text variant="labelSmall" style={styles.errorText}>
              {t(copy.toolLimit, {count: MAX_MCP_TOOLS_PER_CONNECTOR})}
            </Text>
          )}
          {connector.tools.map(tool => {
            const selected = connector.selectedToolNames.includes(tool.name);
            return (
              <View key={tool.name} style={styles.connectorToolRow}>
                <View style={styles.connectorToolInfo}>
                  <Text variant="bodyMedium" style={styles.textLabel}>
                    {tool.title ?? tool.name}
                  </Text>
                  {!!tool.description && (
                    <Text variant="labelSmall" style={styles.textDescription}>
                      {tool.description}
                    </Text>
                  )}
                </View>
                <Switch
                  testID={`mcp-tool-switch-${connector.id}-${tool.name}`}
                  value={selected}
                  accessibilityLabel={tool.title ?? tool.name}
                  onValueChange={value => {
                    const ok = store.setToolSelected(
                      connector.id,
                      tool.name,
                      value,
                    );
                    setShowToolLimit(!ok);
                  }}
                />
              </View>
            );
          })}
          <Button
            mode="text"
            compact
            onPress={() => store.resetToolSelection(connector.id)}>
            {copy.resetTools}
          </Button>
        </List.Accordion>
      )}
    </View>
  );
});

export const McpConnectorsCard: React.FC = observer(() => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const l10n = useContext(L10nContext);
  const copy = l10n.settings.mcpConnectors;
  const store = mcpConnectorStore;

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const addCustom = async () => {
    if (!name.trim()) {
      setAddError(copy.nameRequired);
      return;
    }
    if (!isValidMcpUrl(url)) {
      setAddError(copy.invalidUrl);
      return;
    }
    const id = store.addCustomConnector(name, url);
    if (!id) {
      setAddError(copy.invalidUrl);
      return;
    }
    setAddError(null);
    if (authorization.trim()) {
      await store.setSecret(id, authorization);
    }
    setName('');
    setUrl('');
    setAuthorization('');
    store.setEnabled(id, true);
  };

  return (
    <Card elevation={0} style={styles.card} testID="mcp-connectors-card">
      <Card.Title title={copy.title} />
      <Card.Content>
        <View style={styles.settingItemContainer}>
          <Text variant="labelSmall" style={styles.textDescription}>
            {copy.description}
          </Text>
          {store.connectors.map((connector, index) => (
            <React.Fragment key={connector.id}>
              {index > 0 && <Divider style={styles.divider} />}
              <ConnectorRow connector={connector} copy={copy} styles={styles} />
            </React.Fragment>
          ))}

          <Divider style={styles.divider} />
          <Text variant="titleMedium" style={styles.textLabel}>
            {copy.addCustom}
          </Text>
          <TextInput
            testID="mcp-custom-name-input"
            label={copy.customName}
            value={name}
            onChangeText={setName}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextInput
            testID="mcp-custom-url-input"
            label={copy.customUrl}
            value={url}
            onChangeText={setUrl}
            placeholder={copy.customUrlPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
          />
          <TextInput
            testID="mcp-custom-authorization-input"
            label={copy.authorizationHeader}
            value={authorization}
            onChangeText={setAuthorization}
            placeholder={copy.authorizationPlaceholder}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
          />
          {!!addError && <Text style={styles.errorText}>{addError}</Text>}
          <View style={styles.connectorButtonRow}>
            <Button
              testID="mcp-custom-add-button"
              mode="contained"
              compact
              onPress={addCustom}>
              {copy.add}
            </Button>
          </View>
        </View>
      </Card.Content>
    </Card>
  );
});
