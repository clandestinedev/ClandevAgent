import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';

export interface PreviewFrameProps {
  html: string;
  title: string;
  reloadKey: number;
  style?: StyleProp<ViewStyle>;
}

const WebViewAny = WebView as unknown as React.ComponentType<any>;

export function PreviewFrame({ html, title, reloadKey, style }: PreviewFrameProps) {
  return (
    <View style={[styles.wrap, style]}>
      <WebViewAny
        key={reloadKey}
        source={{ html }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled={false}
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        setSupportMultipleWindows={false}
        accessibilityLabel={title}
        style={styles.webview}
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
  webview: {
    flex: 1,
    backgroundColor: '#0B0B0F',
  },
});
