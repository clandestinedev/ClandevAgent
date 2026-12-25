/// <reference lib="dom" />
import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { buildEditorHtml } from './editorHtml';

export interface CodeEditorProps {
  value: string;
  onChangeText: (value: string) => void;
  language: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function CodeEditor({ value, onChangeText, language, style, testID }: CodeEditorProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const lastFromEditorRef = useRef<string | null>(null);
  const html = useMemo(() => buildEditorHtml(), []);

  const pushValue = (nextValue: string, nextLanguage: string) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: 'clandev-editor-set', value: nextValue, language: nextLanguage }, '*');
  };

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const source = iframeRef.current?.contentWindow;
      if (!source || event.source !== source) return;
      const data = event.data as { type?: string; value?: string } | null;
      if (!data) return;
      if (data.type === 'clandev-editor-ready') {
        readyRef.current = true;
        pushValue(value, language);
      } else if (data.type === 'clandev-editor-change' && typeof data.value === 'string') {
        lastFromEditorRef.current = data.value;
        onChangeText(data.value);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChangeText]);

  useEffect(() => {
    if (value === lastFromEditorRef.current) return;
    pushValue(value, language);
    lastFromEditorRef.current = null;
  }, [value, language]);

  return (
    <View style={[styles.wrap, style]} testID={testID}>
      <iframe
        ref={iframeRef}
        title="Code editor"
        srcDoc={html}
        sandbox="allow-scripts allow-same-origin"
        style={{
          border: 'none',
          width: '100%',
          height: '100%',
          backgroundColor: '#101017',
          display: 'block',
        }}
        onLoad={() => {
          readyRef.current = true;
          pushValue(value, language);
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
});
