import React from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { colors, fonts, radii } from '@/theme';
import { initials } from '@/lib/format';

import { AppText } from './AppText';
import { ClandevMark } from './Logo';

export function Avatar({
  uri,
  name,
  size = 44,
}: {
  uri?: string | null;
  name?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = React.useState(false);
  const showImage = !!uri && !failed;
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 2 },
      ]}
    >
      {showImage ? (
        <Image
          source={{ uri: uri as string }}
          style={{ width: size, height: size, borderRadius: size / 2 }}
          onError={() => setFailed(true)}
          accessibilityLabel={name || 'Avatar'}
        />
      ) : (
        <AppText
          style={{
            fontFamily: fonts.semibold,
            fontSize: size * 0.34,
            color: colors.primaryGlow,
            lineHeight: size * 0.44,
          }}
        >
          {initials(name)}
        </AppText>
      )}
    </View>
  );
}

/** Official Clandev mark in a rounded brand tile, used as the assistant avatar. */
export function AssistantAvatar({ size = 30 }: { size?: number }) {
  return (
    <View
      style={[
        styles.assistant,
        { width: size, height: size, borderRadius: Math.max(9, size * 0.34) },
      ]}
    >
      <ClandevMark size={size * 0.62} color={colors.primaryGlow} strokeWidth={1.5} />
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    overflow: 'hidden',
  },
  assistant: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: radii.sm,
  },
});
