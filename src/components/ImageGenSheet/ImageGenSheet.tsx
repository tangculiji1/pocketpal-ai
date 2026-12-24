import React, {useEffect, useState} from 'react';
import {Alert, Image, View} from 'react-native';
import {Button, Dialog, Portal, Text, TextInput} from 'react-native-paper';
import {launchImageLibrary} from 'react-native-image-picker';
import {v4 as uuidv4} from 'uuid';
import {
  downloadSdModel,
  generateLocalImage,
  sdModelStatus,
} from '../../services/imageGen';
import {chatSessionStore, modelStore} from '../../store';
import {assistant} from '../../utils/chat';

export const ImageGenSheet = ({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) => {
  const [prompt, setPrompt] = useState('');
  const [reference, setReference] = useState<string | null>(null);
  const [strength, setStrength] = useState(0.45);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    if (visible)
      sdModelStatus()
        .then(s => setReady(s.ready))
        .catch(() => {});
  }, [visible]);

  const pickReference = async () => {
    const r = await launchImageLibrary({
      mediaType: 'photo',
      selectionLimit: 1,
      quality: 0.9,
    });
    if (r.assets?.[0]?.uri) setReference(r.assets[0].uri);
  };

  const onDownload = async () => {
    setBusy('Downloading model (~916 MB), keep the app open…');
    try {
      const r = await downloadSdModel();
      setReady(r.ready);
      if (!r.ready) Alert.alert('Download finished but model not found');
    } catch (e: any) {
      Alert.alert('Download failed', String(e?.message ?? e));
    } finally {
      setBusy('');
    }
  };

  const onGenerate = async () => {
    if (!prompt.trim()) return;
    setBusy('Generating on-device…');
    try {
      // Free LLM memory before SD loads (~2 GB peak).
      await modelStore.releaseContext().catch(() => {});
      const img = await generateLocalImage({
        prompt: prompt.trim(),
        referencePath: reference,
        strength,
      });
      await chatSessionStore.addMessageToCurrentSession({
        id: uuidv4(),
        author: assistant,
        createdAt: Date.now(),
        type: 'image',
        name: 'generated.png',
        size: img.size,
        uri: img.uri,
        width: img.width,
        height: img.height,
        metadata: {prompt: prompt.trim(), localImageGen: true},
      } as any);
      onDismiss();
    } catch (e: any) {
      Alert.alert('Generation failed', String(e?.message ?? e));
    } finally {
      setBusy('');
    }
  };

  return (
    <Portal>
      <Dialog visible={visible} onDismiss={onDismiss}>
        <Dialog.Title>Local image generation</Dialog.Title>
        <Dialog.Content>
          {!ready ? (
            <>
              <Text>
                Download the on-device model first (DreamShaper 8, ~916 MB,
                Wi-Fi recommended). Generation then works offline.
              </Text>
              <Button
                mode="contained"
                onPress={onDownload}
                disabled={!!busy}
                style={{marginTop: 12}}>
                Download model
              </Button>
            </>
          ) : (
            <>
              <TextInput
                label="Prompt (English works best)"
                value={prompt}
                onChangeText={setPrompt}
                multiline
              />
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginTop: 8,
                }}>
                <Button onPress={pickReference}>
                  {reference ? 'Change reference' : 'Pick reference photo'}
                </Button>
                {reference ? (
                  <Image
                    source={{uri: reference}}
                    style={{width: 40, height: 40, borderRadius: 6}}
                  />
                ) : null}
              </View>
              {reference ? (
                <>
                  <Text>
                    Redraw strength: {strength.toFixed(2)} (lower keeps the
                    face)
                  </Text>
                  <View style={{flexDirection: 'row'}}>
                    <Button
                      onPress={() =>
                        setStrength(
                          Math.max(0.1, +(strength - 0.05).toFixed(2)),
                        )
                      }>
                      -
                    </Button>
                    <Button
                      onPress={() =>
                        setStrength(
                          Math.min(0.9, +(strength + 0.05).toFixed(2)),
                        )
                      }>
                      +
                    </Button>
                  </View>
                </>
              ) : null}
              <Button
                mode="contained"
                onPress={onGenerate}
                disabled={!!busy || !prompt.trim()}
                style={{marginTop: 8}}>
                Generate
              </Button>
            </>
          )}
          {busy ? <Text style={{marginTop: 8}}>{busy}</Text> : null}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss}>Close</Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
};
