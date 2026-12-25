import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { colors, radii, shadows } from '@/theme';

import { Button } from './Button';
import { AppText } from './AppText';

export function ConfirmDialog({
  visible,
  title,
  body,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  loading = false,
  icon,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: 'danger' | 'primary';
  loading?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const danger = tone === 'danger';
  return (
    <Modal visible={visible} transparent statusBarTranslucent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.root}>
        <Pressable style={StyleSheet.absoluteFill} onPress={loading ? undefined : onCancel} />
        <View style={[styles.card, shadows.card]} testID="confirm-dialog">
          <View style={[styles.iconWrap, { backgroundColor: danger ? colors.dangerSoft : colors.primarySoft }]}>
            <Ionicons
              name={icon ?? (danger ? 'warning-outline' : 'help-circle-outline')}
              size={21}
              color={danger ? colors.danger : colors.primaryGlow}
            />
          </View>
          <AppText variant="h2" align="center" style={{ marginTop: 10 }}>
            {title}
          </AppText>
          {body ? (
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 6 }}>
              {body}
            </AppText>
          ) : null}
          <View style={styles.actions}>
            <Button
              testID="confirm-dialog-cancel"
              label={cancelLabel}
              variant="secondary"
              onPress={onCancel}
              disabled={loading}
              style={{ flex: 1 }}
            />
            <Button
              testID="confirm-dialog-confirm"
              label={confirmLabel}
              variant={danger ? 'danger' : 'primary'}
              onPress={onConfirm}
              loading={loading}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    backgroundColor: colors.overlay,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
  },
});
