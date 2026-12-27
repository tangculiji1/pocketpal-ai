import React, { useEffect, useState } from "react";
import { Alert, Image, ScrollView, View } from "react-native";
import { Chip } from "react-native-paper";
import { Button, Dialog, Portal, Text, TextInput } from "react-native-paper";
import { launchImageLibrary } from "react-native-image-picker";
import { v4 as uuidv4 } from "uuid";
import {
  downloadSdModel,
  generateLocalImage,
  sdModelStatus,
} from "../../services/imageGen";
import { chatSessionStore, modelStore } from "../../store";
import { assistant } from "../../utils/chat";

export const ImageGenSheet = ({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) => {
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState<string | null>(null);
  const [strength, setStrength] = useState(0.45);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (visible)
      sdModelStatus()
        .then((s) => setReady(s.ready))
        .catch(() => {});
  }, [visible]);

  const pickReference = async () => {
    const r = await launchImageLibrary({
      mediaType: "photo",
      selectionLimit: 1,
      quality: 0.9,
    });
    if (r.assets?.[0]?.uri) setReference(r.assets[0].uri);
  };

  const onDownload = async () => {
    setBusy("正在下载生图模型（约 916 MB），别关 App…");
    try {
      const r = await downloadSdModel();
      setReady(r.ready);
      if (!r.ready)
        Alert.alert("下载完了但没找到模型", "删掉重下一次试试。", [
          { text: "知道了" },
        ]);
    } catch (e: any) {
      Alert.alert("模型下载失败", String(e?.message ?? e), [
        { text: "知道了" },
      ]);
    } finally {
      setBusy("");
    }
  };

  const onGenerate = async () => {
    if (!prompt.trim()) return;
    setBusy("正在手机上生成，十几秒，别关页面…");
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
        type: "image",
        name: "generated.png",
        size: img.size,
        uri: img.uri,
        width: img.width,
        height: img.height,
        metadata: { prompt: prompt.trim(), localImageGen: true },
      } as any);
      onDismiss();
    } catch (e: any) {
      Alert.alert("生成失败", String(e?.message ?? e), [{ text: "知道了" }]);
    } finally {
      setBusy("");
    }
  };

  return (
    <Portal>
      <Dialog visible={visible} onDismiss={onDismiss}>
        <Dialog.Title>本地生图</Dialog.Title>
        <Dialog.Content>
          {!ready ? (
            <>
              <Text>
                先下载生图模型（约 916 MB，建议连
                Wi-Fi）。下好后不用网也能在手机上生成。
              </Text>
              <Button
                mode="contained"
                onPress={onDownload}
                disabled={!!busy}
                style={{ marginTop: 12 }}
              >
                下载模型
              </Button>
            </>
          ) : (
            <>
              <TextInput
                label="画面描述（可以写中文）"
                placeholder="比如：长发姑娘穿粉色毛衣裙，抱着玫瑰微笑"
                value={prompt}
                onChangeText={setPrompt}
                multiline
              />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginTop: 8 }}
              >
                {[
                  "长发姑娘",
                  "粉色毛衣裙",
                  "白丝袜",
                  "抱着玫瑰",
                  "清纯淡妆",
                  "微笑",
                  "全身",
                  "婚纱",
                  "旗袍",
                  "汉服",
                  "卧室",
                  "窗边阳光",
                  "花海",
                  "海边",
                  "写实照片",
                ].map((word) => (
                  <Chip
                    key={word}
                    compact
                    style={{ marginRight: 6 }}
                    onPress={() =>
                      setPrompt((prev) =>
                        prev.trim() ? `${prev.trim()}，${word}` : word,
                      )
                    }
                  >
                    {word}
                  </Chip>
                ))}
              </ScrollView>
              <Text style={{ marginTop: 6, opacity: 0.7 }}>
                点上面的词可以拼画面；中文会自动翻成模型懂的英文。
              </Text>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginTop: 8,
                }}
              >
                <Button onPress={pickReference}>
                  {reference ? "换一张参考图" : "选参考图（保脸）"}
                </Button>
                {reference ? (
                  <Image
                    source={{ uri: reference }}
                    style={{ width: 40, height: 40, borderRadius: 6 }}
                  />
                ) : null}
              </View>
              {reference ? (
                <>
                  <Text>
                    重绘强度：{strength.toFixed(2)}
                    （越小越像参考图、越保脸；越大改得越多）
                  </Text>
                  <View style={{ flexDirection: "row" }}>
                    <Button
                      onPress={() =>
                        setStrength(
                          Math.max(0.1, +(strength - 0.05).toFixed(2)),
                        )
                      }
                    >
                      -
                    </Button>
                    <Button
                      onPress={() =>
                        setStrength(
                          Math.min(0.9, +(strength + 0.05).toFixed(2)),
                        )
                      }
                    >
                      +
                    </Button>
                  </View>
                </>
              ) : null}
              <Button
                mode="contained"
                onPress={onGenerate}
                disabled={!!busy || !prompt.trim()}
                style={{ marginTop: 8 }}
              >
                生成图片
              </Button>
            </>
          )}
          {busy ? <Text style={{ marginTop: 8 }}>{busy}</Text> : null}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss}>关闭</Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
};
