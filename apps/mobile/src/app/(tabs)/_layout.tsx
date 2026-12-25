import Tabs from 'expo-router/js-tabs';
import React from 'react';

import { BottomTabBar } from '@/components/navigation/BottomTabBar';
import { colors } from '@/theme';

export default function TabsLayout() {
  return (
    <Tabs
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.bg },
      }}
      tabBar={(props) => <BottomTabBar {...props} />}
    >
      <Tabs.Screen name="chat/index" options={{ title: 'Chat' }} />
      <Tabs.Screen name="drop-doc/index" options={{ title: 'Drop Doc' }} />
      <Tabs.Screen name="code/index" options={{ title: 'Code' }} />
      <Tabs.Screen name="settings/index" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
