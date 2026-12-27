import React, { useEffect, useState } from "react";
import { Alert, Platform, View } from "react-native";
import { Button, Card, Text } from "react-native-paper";
import {
  SD_MODEL_NAME,
  deleteSdModel,
  downloadSdModel,
  sdModelStatus,
} from "../../services/imageGen";

export const ImageGenCard = () => {
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState(0);
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(916258175);
  const refresh = () =>
    sdModelStatus()
      .then((s) => {
        setReady(s.ready);
        setSize(s.sizeBytes);
        setDownloaded(s.partialBytes ?? 0);
        if (s.totalBytes) setTotal(s.totalBytes);
      })
      .catch(() => {});
  useEffect(() => {
    refresh();
  }, []);
  if (Platform.OS !== "ios") return null;
  return (
    <Card elevation={0} style={{ margin: 16, marginBottom: 0 }}>
      <Card.Title title="本地生图" />
      <Card.Content>
        <Text>{SD_MODEL_NAME}</Text>
        <Text>
          {ready
            ? `已下载好（${(size / 1e9).toFixed(2)} GB）。去聊天页点「生图」就能生成。需要 iOS 17 或更新。`
            : "还没下载。约 916 MB，建议连 Wi-Fi；下好后不用网也能生成。"}
        </Text>
        {!ready && downloaded > 0 && (
          <Text>
            {`已下载 ${(downloaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB (${Math.min(100, (downloaded / total) * 100).toFixed(1)}%)`}
          </Text>
        )}
        <View style={{ flexDirection: "row", marginTop: 8 }}>
          {!ready && (
            <Button
              mode="contained"
              disabled={busy}
              onPress={async () => {
                setBusy(true);
                try {
                  await downloadSdModel((p) => {
                    setDownloaded(p.downloadedBytes);
                    setTotal(p.totalBytes);
                  });
                } catch (e: any) {
                  Alert.alert("模型下载失败", String(e?.message ?? e), [
                    { text: "知道了" },
                  ]);
                }
                setBusy(false);
                refresh();
              }}
            >
              {busy ? "正在下载…" : "下载模型"}
            </Button>
          )}
          {!ready && (
            <Button
              disabled={busy}
              onPress={async () => {
                await deleteSdModel();
                refresh();
              }}
            >
              清除未完成下载
            </Button>
          )}
          {ready && (
            <Button
              disabled={busy}
              onPress={async () => {
                await deleteSdModel();
                refresh();
              }}
            >
              删除模型
            </Button>
          )}
        </View>
      </Card.Content>
    </Card>
  );
};
