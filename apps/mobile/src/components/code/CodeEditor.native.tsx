import React, { useCallback, useMemo, useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';

import { buildEditorHtml } from './editorHtml';

export interface CodeEditorProps {
  value: string;
  onChangeText: (value: string) => void;
  language: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const WebViewAny = WebView as unknown as React.ComponentType<any>;

export function CodeEditor({ value, onChangeText, language, style, testID }: CodeEditorProps) {
  const webRef = useRef<any>(null);
  const readyRef = useRef(false);
  const lastFromEditorRef = useRef<string | null>(null);
  const source = useMemo(() => ({html:buildEditorHtml()}), []);

  const pushValue = useCallback((nextValue: string, nextLanguage: string) => {
    webRef.current?.postMessage(
      JSON.stringify({ type: 'clandev-editor-set', value: nextValue, language: nextLanguage }),
    );
  }, []);

  const handleMessage = (event: { nativeEvent: { data: string } }) => {
    try {
      const data = JSON.parse(event.nativeEvent.data) as { type?: string; value?: string };
      if (data.type === 'ready') {
        readyRef.current = true;
        pushValue(value, language);
      } else if (data.type === 'change' && typeof data.value === 'string') {
        if (data.value === value) return;
        lastFromEditorRef.current = data.value;
        onChangeText(data.value);
      }
    } catch {
      // ignore non-JSON messages
    }
  };

  React.useEffect(() => {
    if (value === lastFromEditorRef.current) return;
    pushValue(value, language);
    lastFromEditorRef.current = null;
  }, [value, language, pushValue]);

  return (
    <View style={[styles.wrap, style]} testID={testID}>
      <WebViewAny
        ref={webRef}
        source={source}
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled={false}
        setSupportMultipleWindows={false}
        scrollEnabled={false}
        overScrollMode="never"
        androidLayerType="hardware"
        style={styles.webview}
        containerStyle={styles.webview}
        onMessage={handleMessage}
        onLoadEnd={() => {
          if (!readyRef.current) {
            readyRef.current = true;
            pushValue(value, language);
          }
        }}
      />
    </View>
  );
}

export default CodeEditor;

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: '#101017',
    overflow: 'hidden',
  },
  webview: {
    flex: 1,
    backgroundColor: '#101017',
  },
});
