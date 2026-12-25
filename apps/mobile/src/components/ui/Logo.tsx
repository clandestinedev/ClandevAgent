import React from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { colors, fonts } from '@/theme';

import { AppText } from './AppText';

/**
 * Official Clandev brand mark, extracted verbatim from https://clandev.id
 * (inline brand SVG, viewBox 0 0 32 32). Do not redraw or replace these paths.
 */
export const CLANDEV_MARK_PATHS = [
  'm16 2 12 7v14l-12 7L4 23V9Z',
  'M24 7 9 10 5 21l13 5 9-13-11-8-8 17 17 1',
] as const;

export function ClandevMark({
  size = 28,
  color = colors.text,
  strokeWidth = 1,
}: {
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32" fill="none" accessibilityLabel="Clandev">
      {CLANDEV_MARK_PATHS.map((d) => (
        <Path key={d} d={d} stroke={color} strokeWidth={strokeWidth} />
      ))}
    </Svg>
  );
}

export function ClandevLogo({
  size = 27,
  color = colors.text,
  showWordmark = true,
  subtitle,
  style,
}: {
  size?: number;
  color?: string;
  showWordmark?: boolean;
  subtitle?: string;
  style?: ViewStyle;
}) {
  return (
    <View style={[styles.row, style]}>
      <ClandevMark size={size} color={color} />
      {showWordmark ? (
        <View>
          <AppText
            style={{
              fontFamily: fonts.semibold,
              fontSize: Math.max(12, size * 0.46),
              letterSpacing: size * 0.045,
              lineHeight: size * 0.62,
              color,
            }}
          >
            CLANDEV
          </AppText>
          {subtitle ? (
            <AppText
              variant="eyebrow"
              style={{ color: colors.primaryGlow, fontSize: 8, letterSpacing: 2.2, marginTop: 1 }}
            >
              {subtitle}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
});
