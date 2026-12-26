import { Ionicons } from '@expo/vector-icons';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { useKeyboardVisible } from '@/hooks/useKeyboardVisible';
import { useI18n } from '@/i18n';
import { colors, fonts, layout, radii } from '@/theme';

const TAB_CONFIG: Record<
  string,
  {
    key: 'chat' | 'dropDoc' | 'code' | 'settings';
    match: string;
    icon: keyof typeof Ionicons.glyphMap;
    iconActive: keyof typeof Ionicons.glyphMap;
  }
> = {
  chat: { key: 'chat', match: 'chat', icon: 'chatbubble-ellipses-outline', iconActive: 'chatbubble-ellipses' },
  dropDoc: { key: 'dropDoc', match: 'drop-doc', icon: 'documents-outline', iconActive: 'documents' },
  code: { key: 'code', match: 'code', icon: 'code-slash-outline', iconActive: 'code-slash' },
  settings: { key: 'settings', match: 'settings', icon: 'settings-outline', iconActive: 'settings' },
};

export function BottomTabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const keyboardVisible = useKeyboardVisible();

  if (keyboardVisible) return null;

  return (
    <View style={[styles.wrap, { paddingBottom: insets.bottom }]}>
      <View style={styles.bar}>
        {state.routes.map((route, index) => {
          const entry = Object.values(TAB_CONFIG).find((item) => route.name.startsWith(item.match));
          if (!entry) return null;
          const focused = state.index === index;
          const label = t(`tabs.${entry.key}`);
          const onPress = () => {
            const event = emitter.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            }) as { defaultPrevented?: boolean };
            if (!focused && !event?.defaultPrevented) {
              navigateToTab(route.key);
            }
          };
          return (
            <Pressable
              key={route.key}
              testID={`tab-${entry.match}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              onPress={onPress}
              style={({ pressed }) => [
                styles.item,
                focused && styles.itemActive,
                pressed && { opacity: 0.78 },
              ]}
            >
              <Ionicons
                name={focused ? entry.iconActive : entry.icon}
                size={21}
                color={focused ? colors.primaryGlow : colors.textSecondary}
              />
              <View style={[styles.dot, focused && styles.dotActive]} />
              <AppText
                numberOfLines={1}
                maxFontSizeMultiplier={1.35}
                style={{
                  color: focused ? colors.primaryGlow : colors.textSecondary,
                  fontFamily: focused ? fonts.semibold : fonts.medium,
                  fontSize: 10.5,
                  lineHeight: 13,
                }}
              >
                {label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.bg,
    paddingHorizontal: 8,
    paddingTop: 0,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    width: '100%',
    maxWidth: layout.screenMaxWidth,
    alignSelf: 'center',
    height: layout.tabBarHeight,
    backgroundColor: colors.bg,
  },
  item: {
    flex: 1,
    height: layout.tabBarHeight,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  itemActive: {},
  dot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'transparent',
    marginTop: 1,
  },
  dotActive: {
    backgroundColor: colors.primaryGlow,
  },
});
