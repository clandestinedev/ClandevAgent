import React, { useState } from 'react';
import { Image, Pressable, type StyleProp, type ImageStyle } from 'react-native';

import { BottomSheet } from '@/components/ui/BottomSheet';
import { useI18n } from '@/i18n';

export function ImageAttachmentPreview({ uri, title, imageStyle }: {
  uri: string;
  title: string;
  imageStyle: StyleProp<ImageStyle>;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={t('attachments.previewImage', { name: title })}
        onPress={() => setVisible(true)}>
        <Image source={{ uri }} style={imageStyle} resizeMode="cover" />
      </Pressable>
      {visible ? (
        <BottomSheet visible onClose={() => setVisible(false)} title={title}>
          <Image source={{ uri }} style={{ width: '100%', height: 320 }} resizeMode="contain" />
        </BottomSheet>
      ) : null}
    </>
  );
}
