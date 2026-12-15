import React, {useContext, useEffect, useState} from 'react';
import {View} from 'react-native';
import {
  ActivityIndicator,
  Button,
  SegmentedButtons,
  Text,
} from 'react-native-paper';
import {observer} from 'mobx-react';

import {TextInput} from '../';
import {useTheme} from '../../hooks';
import {cloudTtsSettings, getEngine} from '../../services/tts';
import type {Voice} from '../../services/tts';
import {ttsStore} from '../../store';
import {L10nContext} from '../../utils';

import {createStyles} from './styles';
import {ENGINE_META} from './engineMeta';

const SPEED_OPTIONS = [0.75, 0.9, 1, 1.1, 1.25];

interface CloudEngineGroupProps {
  voices: Voice[];
  renderVoiceRow: (voice: Voice) => React.ReactNode;
}

/**
 * Cloud engine body: service settings (address, API key, model, custom
 * voice, speed), a test-play button, and the voice list. The API key is
 * saved to the device keychain only; the rest persists as plain
 * settings. Until both address and key are present, picking a voice is
 * blocked with a hint instead of failing silently at speak time.
 */
export const CloudEngineGroup: React.FC<CloudEngineGroupProps> = observer(
  ({voices, renderVoiceRow}) => {
    const theme = useTheme();
    const l10n = useContext(L10nContext);
    const styles = createStyles(theme);
    const copy = l10n.voiceAndSpeech;
    const accent = ENGINE_META.cloud.accent;

    const [baseUrlDraft, setBaseUrlDraft] = useState(cloudTtsSettings.baseUrl);
    const [modelDraft, setModelDraft] = useState(cloudTtsSettings.model);
    const [customVoiceDraft, setCustomVoiceDraft] = useState(
      cloudTtsSettings.customVoice,
    );
    const [keyDraft, setKeyDraft] = useState('');
    const [testing, setTesting] = useState(false);

    useEffect(() => {
      cloudTtsSettings.load().then(() => {
        setBaseUrlDraft(cloudTtsSettings.baseUrl);
        setModelDraft(cloudTtsSettings.model);
        setCustomVoiceDraft(cloudTtsSettings.customVoice);
      });
    }, []);

    const hasKey = cloudTtsSettings.apiKey.trim().length > 0;
    const configured = cloudTtsSettings.isConfigured;

    const saveKey = () => {
      cloudTtsSettings
        .setApiKey(keyDraft)
        .then(() => setKeyDraft(''))
        .catch(() => undefined);
    };

    const testVoice = async () => {
      if (testing) {
        await getEngine('cloud')
          .stop()
          .catch(() => undefined);
        setTesting(false);
        return;
      }
      if (!configured) {
        cloudTtsSettings.setLastError(copy.cloudNotConfigured);
        return;
      }
      const current = ttsStore.currentVoice;
      const voice =
        current?.engine === 'cloud'
          ? current
          : (voices[0] ?? {
              id: 'coral',
              name: 'Coral',
              engine: 'cloud' as const,
            });
      setTesting(true);
      cloudTtsSettings.setLastError(null);
      try {
        await getEngine('cloud').play(copy.cloudTestSample, voice);
      } catch (err) {
        cloudTtsSettings.setLastError(
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        setTesting(false);
      }
    };

    return (
      <>
        <View style={styles.engineGroupBody}>
          <Text style={styles.engineGroupTagline}>
            {copy.engineCloudTagline}
          </Text>
          <TextInput
            testID="tts-cloud-base-url"
            label={copy.cloudBaseUrlLabel}
            value={baseUrlDraft}
            onChangeText={setBaseUrlDraft}
            onBlur={() => cloudTtsSettings.setBaseUrl(baseUrlDraft.trim())}
            placeholder={copy.cloudBaseUrlPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            style={styles.cloudField}
          />
          <Text style={styles.cloudFieldHint}>{copy.cloudBaseUrlHint}</Text>
          <TextInput
            testID="tts-cloud-api-key"
            label={copy.cloudApiKeyLabel}
            value={keyDraft}
            onChangeText={setKeyDraft}
            placeholder={
              hasKey ? copy.cloudApiKeySet : copy.cloudApiKeyPlaceholder
            }
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.cloudField}
          />
          <Text style={styles.cloudFieldHint}>{copy.cloudApiKeyHint}</Text>
          <View style={styles.cloudButtonRow}>
            {!!keyDraft.trim() && (
              <Button
                mode="contained"
                compact
                buttonColor={accent}
                onPress={saveKey}
                testID="tts-cloud-save-key">
                {copy.cloudSaveKey}
              </Button>
            )}
            {hasKey && (
              <Button
                mode="text"
                compact
                textColor={accent}
                onPress={() => {
                  cloudTtsSettings.setApiKey('').catch(() => undefined);
                }}
                testID="tts-cloud-clear-key">
                {copy.cloudClearKey}
              </Button>
            )}
          </View>
          <TextInput
            testID="tts-cloud-model"
            label={copy.cloudModelLabel}
            value={modelDraft}
            onChangeText={setModelDraft}
            onBlur={() => cloudTtsSettings.setModel(modelDraft.trim())}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.cloudField}
          />
          <TextInput
            testID="tts-cloud-custom-voice"
            label={copy.cloudCustomVoiceLabel}
            value={customVoiceDraft}
            onChangeText={setCustomVoiceDraft}
            onBlur={() => cloudTtsSettings.setCustomVoice(customVoiceDraft)}
            placeholder={copy.cloudCustomVoicePlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.cloudField}
          />
          <Text style={styles.cloudSpeedLabel}>{copy.cloudSpeedLabel}</Text>
          <SegmentedButtons
            density="high"
            value={String(cloudTtsSettings.speed)}
            onValueChange={value => cloudTtsSettings.setSpeed(Number(value))}
            theme={{
              colors: {
                secondaryContainer: accent,
                onSecondaryContainer: '#FFFFFF',
              },
            }}
            buttons={SPEED_OPTIONS.map(v => ({
              value: String(v),
              label: `${v}×`,
              showSelectedCheck: false,
              style: {minWidth: 0},
              labelStyle: {marginHorizontal: 0, marginVertical: 4},
            }))}
            style={styles.cloudSpeedRow}
          />
          <View style={styles.cloudButtonRow}>
            <Button
              mode="outlined"
              compact
              textColor={accent}
              onPress={testVoice}
              testID="tts-cloud-test-button">
              {testing ? copy.stopPreviewButton : copy.cloudTestButton}
            </Button>
            {testing && <ActivityIndicator size="small" color={accent} />}
          </View>
          {!configured ? (
            <Text style={styles.engineGroupHintText}>
              {copy.cloudNotConfigured}
            </Text>
          ) : null}
          {cloudTtsSettings.lastError ? (
            <Text style={styles.engineGroupErrorText} testID="tts-cloud-error">
              {cloudTtsSettings.lastError}
            </Text>
          ) : null}
          <Text style={styles.engineGroupHintText}>
            {copy.cloudNeedsInternet}
          </Text>
        </View>
        {voices.map(voice => renderVoiceRow(voice))}
      </>
    );
  },
);
