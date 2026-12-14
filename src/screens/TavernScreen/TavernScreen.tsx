import React, {useContext, useEffect, useState} from 'react';
import {Alert, Image, ScrollView, StyleSheet, View} from 'react-native';

import {observer} from 'mobx-react';
import {
  Avatar,
  Button,
  Card,
  Chip,
  Divider,
  List,
  Modal,
  Portal,
  Switch,
  Text,
  TextInput,
} from 'react-native-paper';
import Clipboard from '@react-native-clipboard/clipboard';
import {v4 as uuidv4} from 'uuid';

import {useTheme} from '../../hooks';
import {L10nContext} from '../../utils';
import {ROUTES} from '../../utils/navigationConstants';
import type {MessageType} from '../../utils/types';
import {assistantId} from '../../utils/chat';
import {
  chatSessionStore,
  defaultCompletionSettings,
  tavernAvatarUri,
  tavernStore,
} from '../../store';
import {TavernCardError} from '../../services/tavern/cardParser';
import {tavernGreetings} from '../../services/tavern/prompt';
import {
  TAVERN_COMPLETION_PRESET,
  TAVERN_RECOMMENDED_MODEL,
  TAVERN_RECOMMENDED_MODEL_FILE,
  type TavernCharacter,
  type TavernWorldBookEntry,
} from '../../services/tavern/types';

type Draft = {
  id?: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  alternateGreetings: string;
  mesExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
  tags: string;
};

const emptyDraft: Draft = {
  name: '',
  description: '',
  personality: '',
  scenario: '',
  firstMes: '',
  alternateGreetings: '',
  mesExample: '',
  systemPrompt: '',
  postHistoryInstructions: '',
  creatorNotes: '',
  tags: '',
};

function draftFromCharacter(character: TavernCharacter): Draft {
  return {
    id: character.id,
    name: character.name,
    description: character.description,
    personality: character.personality,
    scenario: character.scenario,
    firstMes: character.firstMes,
    alternateGreetings: character.alternateGreetings.join('\n---\n'),
    mesExample: character.mesExample,
    systemPrompt: character.systemPrompt,
    postHistoryInstructions: character.postHistoryInstructions,
    creatorNotes: character.creatorNotes,
    tags: character.tags.join(', '),
  };
}

export const TavernScreen = observer(({navigation}: any) => {
  const theme = useTheme();
  const l10n = useContext(L10nContext);
  const t = l10n.tavern;
  const styles = createStyles(theme);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [entryDraft, setEntryDraft] = useState<{
    characterId: string;
    entry: TavernWorldBookEntry;
  } | null>(null);
  const [greetingChoice, setGreetingChoice] = useState<{
    character: TavernCharacter;
    greetings: string[];
  } | null>(null);
  const [personaName, setPersonaName] = useState(tavernStore.persona.name);
  const [personaDescription, setPersonaDescription] = useState(
    tavernStore.persona.description,
  );
  const [copied, setCopied] = useState(false);

  const storedPersonaName = tavernStore.persona.name;
  const storedPersonaDescription = tavernStore.persona.description;
  useEffect(() => {
    setPersonaName(storedPersonaName);
    setPersonaDescription(storedPersonaDescription);
  }, [storedPersonaName, storedPersonaDescription]);

  const startChat = async (character: TavernCharacter, greeting?: string) => {
    const avatarUri = tavernAvatarUri(character);
    const initialMessages: MessageType.Any[] = greeting
      ? [
          {
            author: {
              id: assistantId,
              firstName: character.name,
              imageUrl: avatarUri ?? undefined,
            },
            createdAt: Date.now(),
            id: uuidv4(),
            text: greeting,
            type: 'text',
            metadata: {tavernGreeting: true},
          } as MessageType.Text,
        ]
      : [];
    chatSessionStore.newChatPalId = undefined;
    chatSessionStore.newChatSettingsSource = 'custom';
    await chatSessionStore.createNewSession(character.name, initialMessages, {
      ...defaultCompletionSettings,
      ...TAVERN_COMPLETION_PRESET,
    });
    if (chatSessionStore.activeSessionId) {
      tavernStore.bindSession(chatSessionStore.activeSessionId, character.id);
    }
    navigation.navigate(ROUTES.CHAT);
  };

  const handleStart = (character: TavernCharacter) => {
    const greetings = tavernGreetings(character, tavernStore.persona);
    if (greetings.length > 1) {
      setGreetingChoice({character, greetings});
    } else {
      startChat(character, greetings[0]).catch(() => undefined);
    }
  };

  const handleImport = async () => {
    try {
      await tavernStore.importCharacterCard();
    } catch (error) {
      const message =
        error instanceof TavernCardError && error.code === 'tooLarge'
          ? t.importTooLarge
          : t.importFailed;
      Alert.alert(t.title, message);
    }
  };

  const handleDelete = (character: TavernCharacter) => {
    Alert.alert(t.deleteTitle, t.deleteMessage, [
      {text: t.cancel, style: 'cancel'},
      {
        text: t.delete,
        style: 'destructive',
        onPress: () => {
          tavernStore.deleteCharacter(character.id).catch(() => undefined);
        },
      },
    ]);
  };

  const saveDraft = () => {
    if (!draft) {
      return;
    }
    if (!draft.name.trim()) {
      Alert.alert(t.title, t.nameRequired);
      return;
    }
    const fields = {
      name: draft.name.trim(),
      description: draft.description,
      personality: draft.personality,
      scenario: draft.scenario,
      firstMes: draft.firstMes,
      alternateGreetings: draft.alternateGreetings
        .split(/\n---\n/)
        .map(greeting => greeting.trim())
        .filter(greeting => greeting.length > 0),
      mesExample: draft.mesExample,
      systemPrompt: draft.systemPrompt,
      postHistoryInstructions: draft.postHistoryInstructions,
      creatorNotes: draft.creatorNotes,
      tags: draft.tags
        .split(',')
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0),
    };
    if (draft.id) {
      tavernStore.updateCharacter(draft.id, fields);
    } else {
      tavernStore.createCharacter(fields);
    }
    setDraft(null);
  };

  const renderField = (label: string, key: keyof Draft, multiline = true) => (
    <TextInput
      label={label}
      value={String(draft?.[key] ?? '')}
      onChangeText={value =>
        setDraft(current => (current ? {...current, [key]: value} : current))
      }
      mode="outlined"
      multiline={multiline}
      style={styles.input}
    />
  );

  if (entryDraft) {
    const {characterId, entry} = entryDraft;
    const setEntry = (updates: Partial<TavernWorldBookEntry>) =>
      setEntryDraft({characterId, entry: {...entry, ...updates}});
    return (
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}>
        <Text variant="titleLarge" style={styles.heading}>
          {t.worldBook}
        </Text>
        <TextInput
          label={t.entryName}
          value={entry.name}
          onChangeText={value => setEntry({name: value})}
          mode="outlined"
          style={styles.input}
        />
        <TextInput
          label={t.entryKeys}
          value={entry.keys.join(', ')}
          onChangeText={value =>
            setEntry({
              keys: value
                .split(',')
                .map(key => key.trim())
                .filter(key => key.length > 0),
            })
          }
          mode="outlined"
          style={styles.input}
        />
        <TextInput
          label={t.entrySecondaryKeys}
          value={entry.secondaryKeys.join(', ')}
          onChangeText={value =>
            setEntry({
              secondaryKeys: value
                .split(',')
                .map(key => key.trim())
                .filter(key => key.length > 0),
            })
          }
          mode="outlined"
          style={styles.input}
        />
        <TextInput
          label={t.entryContent}
          value={entry.content}
          onChangeText={value => setEntry({content: value})}
          mode="outlined"
          multiline
          style={styles.input}
        />
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>{t.entryConstant}</Text>
          <Switch
            value={entry.constant}
            onValueChange={value => setEntry({constant: value})}
          />
        </View>
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>{t.entrySelective}</Text>
          <Switch
            value={entry.selective}
            onValueChange={value => setEntry({selective: value})}
          />
        </View>
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>{t.enabled}</Text>
          <Switch
            value={entry.enabled}
            onValueChange={value => setEntry({enabled: value})}
          />
        </View>
        <View style={styles.buttonRow}>
          <Button mode="outlined" onPress={() => setEntryDraft(null)}>
            {t.cancel}
          </Button>
          <Button
            mode="contained"
            onPress={() => {
              tavernStore.upsertWorldBookEntry(characterId, entry);
              setEntryDraft(null);
            }}>
            {t.save}
          </Button>
        </View>
      </ScrollView>
    );
  }

  if (draft) {
    const character = draft.id ? tavernStore.getCharacter(draft.id) : undefined;
    return (
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}>
        <Text variant="titleLarge" style={styles.heading}>
          {draft.id ? t.edit : t.newCharacter}
        </Text>
        {renderField(t.name, 'name', false)}
        {renderField(t.description, 'description')}
        {renderField(t.personality, 'personality')}
        {renderField(t.scenario, 'scenario')}
        {renderField(t.firstMes, 'firstMes')}
        {renderField(t.alternateGreetings, 'alternateGreetings')}
        {renderField(t.mesExample, 'mesExample')}
        {renderField(t.systemPrompt, 'systemPrompt')}
        {renderField(t.postHistory, 'postHistoryInstructions')}
        {renderField(t.creatorNotes, 'creatorNotes')}
        {renderField(t.tags, 'tags', false)}
        <View style={styles.buttonRow}>
          <Button mode="outlined" onPress={() => setDraft(null)}>
            {t.cancel}
          </Button>
          <Button mode="contained" onPress={saveDraft}>
            {t.save}
          </Button>
        </View>

        {character ? (
          <>
            <Divider style={styles.divider} />
            <Text variant="titleMedium" style={styles.heading}>
              {t.worldBook}
            </Text>
            {character.worldBook.length === 0 ? (
              <Text style={styles.muted}>{t.worldBookEmpty}</Text>
            ) : (
              character.worldBook.map(entry => (
                <List.Item
                  key={entry.id}
                  title={entry.name || entry.keys.join(', ') || t.worldBook}
                  description={`${entry.constant ? `${t.constant} · ` : ''}${entry.keys.join(', ')}`}
                  onPress={() =>
                    setEntryDraft({characterId: character.id, entry})
                  }
                  right={() => (
                    <View style={styles.entryActions}>
                      <Switch
                        value={entry.enabled}
                        onValueChange={() =>
                          tavernStore.toggleWorldBookEntry(
                            character.id,
                            entry.id,
                          )
                        }
                      />
                      <Button
                        compact
                        onPress={() =>
                          tavernStore.removeWorldBookEntry(
                            character.id,
                            entry.id,
                          )
                        }>
                        {t.delete}
                      </Button>
                    </View>
                  )}
                />
              ))
            )}
            <Button
              mode="outlined"
              style={styles.addEntryButton}
              onPress={() =>
                setEntryDraft({
                  characterId: character.id,
                  entry: {
                    id: uuidv4(),
                    name: '',
                    keys: [],
                    secondaryKeys: [],
                    content: '',
                    enabled: true,
                    constant: false,
                    selective: false,
                    selectiveLogic: 0,
                    insertionOrder: character.worldBook.length,
                    priority: 0,
                    caseSensitive: false,
                  },
                })
              }>
              {t.addEntry}
            </Button>
          </>
        ) : null}
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.muted}>{t.subtitle}</Text>
      <Text style={styles.muted}>{t.presetNote}</Text>

      <View style={styles.buttonRow}>
        <Button mode="contained" onPress={handleImport}>
          {t.importCard}
        </Button>
        <Button mode="outlined" onPress={() => setDraft({...emptyDraft})}>
          {t.newCharacter}
        </Button>
      </View>
      <Text style={styles.muted}>{t.importHint}</Text>

      <Card style={styles.card}>
        <Card.Title title={t.persona} />
        <Card.Content>
          <TextInput
            label={t.personaName}
            value={personaName}
            onChangeText={setPersonaName}
            mode="outlined"
            style={styles.input}
          />
          <TextInput
            label={t.personaDescription}
            value={personaDescription}
            onChangeText={setPersonaDescription}
            mode="outlined"
            multiline
            style={styles.input}
          />
          <Text style={styles.muted}>{t.personaHint}</Text>
          <Button
            mode="contained-tonal"
            onPress={() =>
              tavernStore.setPersona({
                name: personaName,
                description: personaDescription,
              })
            }>
            {t.save}
          </Button>
        </Card.Content>
      </Card>

      <Card style={styles.card}>
        <Card.Title title={t.recommendedModel} />
        <Card.Content>
          <Text selectable style={styles.modelName}>
            {TAVERN_RECOMMENDED_MODEL}
          </Text>
          <Text selectable style={styles.muted}>
            {TAVERN_RECOMMENDED_MODEL_FILE}
          </Text>
          <Text style={styles.muted}>{t.recommendedModelHint}</Text>
          <Button
            mode="contained-tonal"
            onPress={() => {
              Clipboard.setString(TAVERN_RECOMMENDED_MODEL);
              setCopied(true);
            }}>
            {copied ? t.copied : t.copyModelName}
          </Button>
        </Card.Content>
      </Card>

      {tavernStore.characters.map(character => {
        const avatarUri = tavernAvatarUri(character);
        const badge =
          character.source === 'sample'
            ? t.sampleBadge
            : character.source === 'imported'
              ? t.importedBadge
              : t.manualBadge;
        return (
          <Card key={character.id} style={styles.card}>
            <Card.Content>
              <View style={styles.characterHeader}>
                {avatarUri ? (
                  <Image source={{uri: avatarUri}} style={styles.avatar} />
                ) : (
                  <Avatar.Text
                    size={56}
                    label={character.name.slice(0, 1).toUpperCase()}
                  />
                )}
                <View style={styles.characterTitle}>
                  <Text variant="titleMedium">{character.name}</Text>
                  <View style={styles.chipRow}>
                    <Chip compact>{badge}</Chip>
                    <Chip compact>
                      {`${character.worldBook.length} ${t.entriesCount}`}
                    </Chip>
                  </View>
                </View>
              </View>
              {character.description ? (
                <Text numberOfLines={3} style={styles.muted}>
                  {character.description}
                </Text>
              ) : null}
              {character.tags.length > 0 ? (
                <View style={styles.chipRow}>
                  {character.tags.map(tag => (
                    <Chip key={tag} compact>
                      {tag}
                    </Chip>
                  ))}
                </View>
              ) : null}
              <View style={styles.buttonRow}>
                <Button mode="contained" onPress={() => handleStart(character)}>
                  {t.startChat}
                </Button>
                <Button
                  mode="outlined"
                  onPress={() => setDraft(draftFromCharacter(character))}>
                  {t.edit}
                </Button>
                <Button mode="text" onPress={() => handleDelete(character)}>
                  {t.delete}
                </Button>
              </View>
            </Card.Content>
          </Card>
        );
      })}

      <Portal>
        <Modal
          visible={greetingChoice !== null}
          onDismiss={() => setGreetingChoice(null)}
          contentContainerStyle={[
            styles.modal,
            {backgroundColor: theme.colors.background},
          ]}>
          <Text variant="titleMedium" style={styles.heading}>
            {t.chooseGreeting}
          </Text>
          <ScrollView>
            {greetingChoice?.greetings.map((greeting, index) => (
              <List.Item
                key={index}
                title={`${t.greetingDefault} ${index + 1}`}
                description={greeting}
                descriptionNumberOfLines={4}
                onPress={() => {
                  const character = greetingChoice.character;
                  setGreetingChoice(null);
                  startChat(character, greeting).catch(() => undefined);
                }}
              />
            ))}
          </ScrollView>
          <Button onPress={() => setGreetingChoice(null)}>{t.cancel}</Button>
        </Modal>
      </Portal>
    </ScrollView>
  );
});

const createStyles = (theme: any) =>
  StyleSheet.create({
    container: {flex: 1, backgroundColor: theme.colors.background},
    content: {padding: 16, paddingBottom: 48},
    heading: {marginBottom: 12},
    muted: {color: theme.colors.onSurfaceVariant, marginBottom: 12},
    input: {marginBottom: 12},
    card: {marginTop: 16},
    buttonRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginVertical: 8,
      alignItems: 'center',
    },
    characterHeader: {flexDirection: 'row', alignItems: 'center', gap: 12},
    characterTitle: {flex: 1},
    avatar: {width: 56, height: 56, borderRadius: 28},
    chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6},
    modelName: {fontWeight: '600', marginBottom: 4},
    divider: {marginVertical: 20},
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 12,
    },
    switchLabel: {flex: 1, marginRight: 12},
    entryActions: {flexDirection: 'row', alignItems: 'center'},
    addEntryButton: {marginTop: 12},
    modal: {margin: 20, padding: 20, borderRadius: 16, maxHeight: '80%'},
  });
