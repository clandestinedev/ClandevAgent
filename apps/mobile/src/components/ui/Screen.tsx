import React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, layout } from '@/theme';

export function Screen({
  children,
  style,
  topInset = false,
  bottomInset = false,
  testID,
}: {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  topInset?: boolean;
  bottomInset?: boolean;
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View testID={testID} style={[styles.root, style]}>
      <View
        style={[
          styles.column,
          {
            paddingTop: topInset ? insets.top : 0,
            paddingBottom: bottomInset ? insets.bottom : 0,
          },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

export function ScreenScroll({
  children,
  contentContainerStyle,
  topInset = false,
  bottomInset = false,
  refreshControl,
  testID,
}: {
  children?: React.ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  topInset?: boolean;
  bottomInset?: boolean;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={0}
    >
      <ScrollView
        testID={testID}
        style={styles.root}
        contentContainerStyle={[styles.scrollContent, contentContainerStyle]}
        keyboardShouldPersistTaps="handled"
        removeClippedSubviews={false}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl}
      >
        <View
          style={[
            styles.column,
            {
              paddingTop: topInset ? insets.top : 0,
              paddingBottom: bottomInset ? insets.bottom : 0,
            },
          ]}
        >
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  column: {
    flex: 1,
    width: '100%',
    maxWidth: layout.screenMaxWidth,
    alignSelf: 'center',
  },
  scrollContent: {
    flexGrow: 1,
  },
});
