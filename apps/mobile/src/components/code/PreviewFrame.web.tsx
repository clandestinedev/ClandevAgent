/// <reference lib="dom" />
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

export interface PreviewFrameProps {
  html: string;
  title: string;
  reloadKey: number;
  style?: StyleProp<ViewStyle>;
}

export function PreviewFrame({ html, title, reloadKey, style }: PreviewFrameProps) {
  return (
    <View style={[styles.wrap, style]}>
      <iframe
        key={reloadKey}
        title={title}
        srcDoc={html}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ border: 'none', width: '100%', height: '100%', backgroundColor: '#0b0b0f', display: 'block' }}
      />
    </View>
  );
}

export default PreviewFrame;

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    overflow: 'hidden',
    backgroundColor: '#0B0B0F',
  },
});
