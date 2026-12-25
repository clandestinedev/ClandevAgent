import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import type { ProviderId } from '@/types/api';
import { colors, fonts, radii } from '@/theme';

import { AppText } from './AppText';

export const PROVIDER_META: Record<
  ProviderId,
  { icon: keyof typeof Ionicons.glyphMap; letter: string; tint: string; soft: string }
> = {
  openai_compatible: { icon: 'sparkles-outline', letter: 'OA', tint: colors.primaryGlow, soft: colors.primarySoft },
  anthropic: { icon: 'terminal-outline', letter: 'AN', tint: '#FBBF6B', soft: colors.warningSoft },
  gemini: { icon: 'diamond-outline', letter: 'GM', tint: colors.info, soft: colors.infoSoft },
};

export function ProviderGlyph({ provider, size = 32 }: { provider: ProviderId; size?: number }) {
  const meta = PROVIDER_META[provider];
  return (
    <View
      style={[
        styles.glyph,
        {
          width: size,
          height: size,
          borderRadius: radii.sm,
          backgroundColor: meta.soft,
        },
      ]}
    >
      <Ionicons name={meta.icon} size={size * 0.48} color={meta.tint} />
    </View>
  );
}

export function CapabilityChips({
  capabilities,
  max,
  t,
}: {
  capabilities: string[];
  max?: number;
  t: (key: string, vars?: Record<string, string | number>) => string;
}) {
  const map: Record<string, string> = {
    streaming: t('modelPicker.capabilityStreaming'),
    vision: t('modelPicker.capabilityVision'),
    web_search: t('modelPicker.capabilityWebSearch'),
    image_generation: t('modelPicker.capabilityImage'),
    code: t('modelPicker.capabilityCode'),
    agent_tools: t('modelPicker.capabilityAgentTools'),
  };
  const list = max ? capabilities.slice(0, max) : capabilities;
  const rest = max ? capabilities.length - list.length : 0;
  return (
    <View style={styles.chips}>
      {list.map((cap) => (
        <View key={cap} style={styles.chip}>
          <AppText
            style={{ color: colors.textSecondary, fontFamily: fonts.medium, fontSize: 9.5, lineHeight: 13 }}
          >
            {map[cap] || cap}
          </AppText>
        </View>
      ))}
      {rest > 0 ? (
        <View style={styles.chip}>
          <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 9.5, lineHeight: 13 }}>
            +{rest}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  glyph: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  chip: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: radii.xs,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
});
