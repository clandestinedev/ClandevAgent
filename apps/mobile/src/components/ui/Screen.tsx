import React, { createContext, useCallback, useEffect, useRef } from 'react';
import {
  KeyboardAvoidingView,
  Keyboard,
  TextInput,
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

type Field = React.ComponentRef<typeof TextInput>;
export const FormFocus = createContext<((input: Field | null) => void) | null>(null);

export function FormScroll({ children, ...props }: React.ComponentProps<typeof ScrollView>) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const focused = useRef<Field | null>(null);
  const offset = useRef(0);
  const frame = useRef<number | undefined>(undefined);
  const reveal = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const field = focused.current;
      if (!field) return;
      ref.current?.measureInWindow((_, top, _width, height) => {
        field.measureInWindow?.((_, y, _w, h) => {
          if (focused.current !== field || !h || !height) return;
          const gap = Math.min(92, Math.max(12, height - h - 32));
          const delta = y < top + 20 ? y - top - 20 : Math.max(0, y + h + gap - top - height);
          if (delta) ref.current?.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
        });
      });
    });
  }, []);
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', reveal);
    return () => {
      sub.remove();
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, [reveal]);
  const focus = useCallback((input: Field | null) => {
    focused.current = input;
    if (input) reveal();
  }, [reveal]);
  return (
    <ScrollView {...props} ref={ref} scrollEventThrottle={16}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; props.onScroll?.(event); }}
      onLayout={event => { props.onLayout?.(event); reveal(); }}>
      <FormFocus.Provider value={focus}>{children}</FormFocus.Provider>
    </ScrollView>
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
  const scroll = (
    <FormScroll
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
          styles.column, { flex: 0, flexGrow: 1, flexShrink: 0 },
          {
            paddingTop: topInset ? insets.top : 0,
            paddingBottom: bottomInset ? insets.bottom : 0,
          },
        ]}
      >
        {children}
      </View>
    </FormScroll>
  );
  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding" keyboardVerticalOffset={0}>
      {scroll}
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
