import { Ionicons } from '@expo/vector-icons';
import React, { forwardRef, useState } from 'react';
import {
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { colors, fonts, radii } from '@/theme';

import { AppText } from './AppText';

export interface InputProps extends Omit<TextInputProps, 'style'> {
  label?: string;
  hint?: string;
  error?: string | null;
  leftIcon?: keyof typeof Ionicons.glyphMap;
  rightElement?: React.ReactNode;
  containerStyle?: StyleProp<ViewStyle>;
  inputStyle?: TextInputProps['style'];
  optionalLabel?: string;
}

export const Input = forwardRef<React.ComponentRef<typeof TextInput>, InputProps>(function Input(
  {
    label,
    hint,
    error,
    leftIcon,
    rightElement,
    containerStyle,
    inputStyle,
    multiline,
    optionalLabel,
    onFocus,
    onBlur,
    ...rest
  },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const borderColor = error ? colors.danger : focused ? colors.primary : colors.border;

  return (
    <View style={containerStyle}>
      {label ? (
        <View style={styles.labelRow}>
          <AppText variant="smallMedium" color={colors.text}>
            {label}
          </AppText>
          {optionalLabel ? (
            <AppText variant="small" color={colors.textSecondary}>
              {optionalLabel}
            </AppText>
          ) : null}
        </View>
      ) : null}
      <View
        style={[
          styles.field,
          multiline && styles.fieldMultiline,
          { borderColor, backgroundColor: colors.surface },
          focused && styles.focused,
        ]}
      >
        {leftIcon ? (
          <View
            pointerEvents="none"
            style={multiline ? styles.iconWrapMultiline : styles.iconWrap}
          >
            <Ionicons
              name={leftIcon}
              size={17}
              color={focused ? colors.primaryGlow : colors.textSecondary}
            />
          </View>
        ) : null}
        <TextInput
          ref={ref}
          {...rest}
          multiline={multiline}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          placeholderTextColor="rgba(165, 161, 181, 0.55)"
          selectionColor={colors.primaryGlow}
          cursorColor={colors.primaryGlow}
          style={[
            styles.input,
            leftIcon && styles.inputWithIcon,
            multiline && styles.inputMultiline,
            rest.editable === false && { opacity: 0.6 },
            inputStyle,
          ]}
        />
        {rightElement ? <View style={styles.right}>{rightElement}</View> : null}
      </View>
      {error ? (
        <View style={styles.helperRow}>
          <Ionicons name="alert-circle-outline" size={13} color={colors.danger} />
          <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
            {error}
          </AppText>
        </View>
      ) : hint ? (
        <AppText variant="small" color={colors.textSecondary} style={styles.hint}>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 5,
  },
  field: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 42,
    borderRadius: radii.md,
    borderWidth: 1,
    paddingHorizontal: 11,
  },
  fieldMultiline: {
    alignItems: 'flex-start',
    paddingVertical: 9,
  },
  focused: {
    shadowColor: colors.primary,
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
  },
  iconWrap: {
    position: 'absolute',
    left: 11,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  iconWrapMultiline: {
    position: 'absolute',
    left: 11,
    top: 9,
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 14.5,
    lineHeight: 20,
    paddingVertical: 0,
    minHeight: 40,
    ...(typeof navigator !== 'undefined' && /web/i.test(navigator.product || '')
      ? ({ outlineStyle: 'none' } as object)
      : {}),
  },
  inputWithIcon: {
    paddingLeft: 25,
  },
  inputMultiline: {
    minHeight: 80,
    textAlignVertical: 'top',
    paddingTop: 0,
  },
  right: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    marginTop: 6,
  },
  helperRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
    marginTop: 6,
  },
});
