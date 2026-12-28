import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';
import { isolatedPreview } from '@/lib/preview';
import { AppText } from '@/components/ui/AppText';
import { useI18n } from '@/i18n';

export interface PreviewFrameProps {
  html: string;
  title: string;
  reloadKey: number;
  style?: StyleProp<ViewStyle>;
}

const WebViewAny = WebView as unknown as React.ComponentType<any>;

export function PreviewFrame({ html, title, reloadKey, style }: PreviewFrameProps) {
  const source=React.useMemo(()=>({html:isolatedPreview(html)}),[html]);
  const [failed,setFailed]=React.useState(false);
  const { t }=useI18n();
  return (
    <View style={[styles.wrap, style]}>
      {failed && <AppText>{t('common.error')}</AppText>}
      <WebViewAny
        key={reloadKey}
        source={source}
        incognito
        startInLoadingState
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        javaScriptCanOpenWindowsAutomatically={false}
        mixedContentMode="never"
        onError={()=>setFailed(true)}
        onShouldStartLoadWithRequest={({url}:{url:string})=>['about:blank','about:srcdoc'].includes(url)}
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
