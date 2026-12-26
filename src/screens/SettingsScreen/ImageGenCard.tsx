import React, {useEffect, useState} from 'react';
import {Alert, Platform, View} from 'react-native';
import {Button, Card, Text} from 'react-native-paper';
import {
  SD_MODEL_NAME,
  deleteSdModel,
  downloadSdModel,
  sdModelStatus,
} from '../../services/imageGen';

export const ImageGenCard = () => {
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState(0);
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(916258175);
  const refresh = () =>
    sdModelStatus()
      .then(s => {
        setReady(s.ready);
        setSize(s.sizeBytes);
        setDownloaded(s.partialBytes ?? 0);
        if (s.totalBytes) setTotal(s.totalBytes);
      })
      .catch(() => {});
  useEffect(() => {
    refresh();
  }, []);
  if (Platform.OS !== 'ios') return null;
  return (
    <Card elevation={0} style={{margin: 16, marginBottom: 0}}>
      <Card.Title title="Local image generation" />
      <Card.Content>
        <Text>{SD_MODEL_NAME}</Text>
        <Text>
          {ready
            ? `Downloaded (${(size / 1e9).toFixed(2)} GB). Use the 生图 button in chat. Needs iOS 17+.`
            : 'Not downloaded. ~916 MB, Wi-Fi recommended. Runs offline after download.'}
        </Text>
        {!ready && downloaded > 0 && (
          <Text>
            {`已下载 ${(downloaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB (${Math.min(100, (downloaded / total) * 100).toFixed(1)}%)`}
          </Text>
        )}
        <View style={{flexDirection: 'row', marginTop: 8}}>
          {!ready && (
            <Button
              mode="contained"
              disabled={busy}
              onPress={async () => {
                setBusy(true);
                try {
                  await downloadSdModel(p => {
                    setDownloaded(p.downloadedBytes);
                    setTotal(p.totalBytes);
                  });
                } catch (e: any) {
                  Alert.alert('Download failed', String(e?.message ?? e));
                }
                setBusy(false);
                refresh();
              }}>
              {busy ? 'Downloading…' : 'Download'}
            </Button>
          )}
          {!ready && (
            <Button
              disabled={busy}
              onPress={async () => {
                await deleteSdModel();
                refresh();
              }}>
              清除未完成下载
            </Button>
          )}
          {ready && (
            <Button
              disabled={busy}
              onPress={async () => {
                await deleteSdModel();
                refresh();
              }}>
              Delete model
            </Button>
          )}
        </View>
      </Card.Content>
    </Card>
  );
};
