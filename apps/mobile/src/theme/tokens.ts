/**
 * ClandevAgent design tokens — the single source of truth for the Compact Premium Dark UI.
 * Baseline sizes follow a compact mobile-first scale; components still allow font scaling
 * and flex layouts so small/large screens and accessibility settings are respected.
 */
export const colors = {
  bg: '#0B0B0F',
  surface: '#16161E',
  elevated: '#20202B',
  primary: '#8B5CF6',
  primaryGlow: '#B49AFF',
  text: '#F5F3FF',
  textSecondary: '#A5A1B5',
  border: '#30303D',
  // Derived tints of the tokens above (no new hues).
  primarySoft: 'rgba(139, 92, 246, 0.14)',
  primarySofter: 'rgba(139, 92, 246, 0.08)',
  primaryBorder: 'rgba(139, 92, 246, 0.42)',
  glowSoft: 'rgba(180, 154, 255, 0.12)',
  surfaceGlass: 'rgba(22, 22, 30, 0.94)',
  overlay: 'rgba(4, 4, 8, 0.74)',
  borderSoft: 'rgba(48, 48, 61, 0.55)',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.12)',
  warning: '#FBBF6B',
  warningSoft: 'rgba(251, 191, 107, 0.12)',
  success: '#6EE7B7',
  successSoft: 'rgba(110, 231, 183, 0.12)',
  info: '#93C5FD',
  infoSoft: 'rgba(147, 197, 253, 0.12)',
  black: '#000000',
  white: '#FFFFFF',
} as const;

export const radii = {
  xs: 6,
  sm: 10,
  md: 12,
  lg: 14,
  xl: 18,
  xxl: 22,
  pill: 999,
} as const;

export const spacing = {
  xxs: 4,
  xs: 6,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  mono: 'JetBrainsMono_400Regular',
  monoMedium: 'JetBrainsMono_500Medium',
  monoBold: 'JetBrainsMono_700Bold',
} as const;

export const layout = {
  screenMaxWidth: 560,
  contentPadding: 16,
  tabBarHeight: 56,
  tabBarMargin: 0,
  headerHeight: 46,
  controlSm: 32,
  controlMd: 42,
  controlLg: 48,
  touchTarget: 44,
} as const;

export const shadows = {
  glow: {
    shadowColor: colors.primary,
    shadowOpacity: 0.2,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  card: {
    shadowColor: colors.black,
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
    elevation: 3,
  },
  sheet: {
    shadowColor: colors.black,
    shadowOpacity: 0.45,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: -6 },
    elevation: 18,
  },
} as const;

export const typography = {
  display: { fontFamily: fonts.bold, fontSize: 25, lineHeight: 30, letterSpacing: -0.5 },
  h1: { fontFamily: fonts.bold, fontSize: 21, lineHeight: 25, letterSpacing: -0.3 },
  h2: { fontFamily: fonts.semibold, fontSize: 17, lineHeight: 21, letterSpacing: -0.15 },
  h3: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, letterSpacing: -0.1 },
  body: { fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21 },
  bodyMedium: { fontFamily: fonts.medium, fontSize: 14.5, lineHeight: 21 },
  small: { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 18 },
  smallMedium: { fontFamily: fonts.medium, fontSize: 12.5, lineHeight: 18 },
  caption: { fontFamily: fonts.medium, fontSize: 10.5, lineHeight: 14, letterSpacing: 0.3 },
  eyebrow: { fontFamily: fonts.monoMedium, fontSize: 9.5, lineHeight: 12, letterSpacing: 1.35 },
  mono: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
} as const;

export type Locale = 'id' | 'en';
export type ColorToken = keyof typeof colors;
