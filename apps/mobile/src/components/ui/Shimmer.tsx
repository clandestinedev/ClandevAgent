import { LinearGradient } from 'expo-linear-gradient';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  StyleSheet,
  View,
  type DimensionValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { colors, fonts, radii } from '@/theme';

import { AppText } from './AppText';

export function Shimmer({
  height = 4,
  width = '100%',
  radius = radii.pill,
  style,
  trackColor = colors.elevated,
}: {
  height?: number;
  width?: DimensionValue;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  trackColor?: string;
}) {
  const [trackWidth, setTrackWidth] = useState(0);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!trackWidth) return;
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1300,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [progress, trackWidth]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-trackWidth * 0.5, trackWidth],
  });

  return (
    <View
      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
      style={[
        { height, width, borderRadius: radius, backgroundColor: trackColor, overflow: 'hidden' },
        style,
      ]}
    >
      {trackWidth > 0 ? (
        <Animated.View
          style={{
            width: '55%',
            height: '100%',
            transform: [{ translateX }],
          }}
        >
          <LinearGradient
            colors={['transparent', colors.primary, colors.primaryGlow, 'transparent']}
            locations={[0, 0.35, 0.65, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

export function Skeleton({
  width = '100%',
  height = 14,
  radius = radii.xs,
  style,
}: {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const opacity = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.95, duration: 800, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.45, duration: 800, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <Animated.View
      style={[
        { width, height, borderRadius: radius, backgroundColor: colors.elevated, opacity },
        style,
      ]}
    />
  );
}

/** Purple activity indicator paired with a live status label. */
export function ActivityStatus({
  label,
  detail,
  compact = false,
}: {
  label: string;
  detail?: string | null;
  compact?: boolean;
}) {
  return (
    <View style={styles.activityRow} accessibilityLiveRegion="polite">
      <View style={styles.spinnerWrap}>
        <ActivityIndicator size="small" color={colors.primaryGlow} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText
          style={{
            color: colors.primaryGlow,
            fontFamily: fonts.medium,
            fontSize: compact ? 12.5 : 13.5,
            lineHeight: compact ? 17 : 19,
          }}
        >
          {label}
        </AppText>
        {detail ? (
          <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
            {detail}
          </AppText>
        ) : null}
        {!compact ? <Shimmer height={2} style={{ marginTop: 7 }} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  spinnerWrap: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
});
