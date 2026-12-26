const { withAndroidManifest } = require('expo/config-plugins');

/**
 * Keyboard layout is managed in JS (KeyboardAvoidingView + bottom-tab hiding).
 * Android's adjustResize races with TextInput focus/layout on fast keyboard
 * transitions (and is unreliable under edge-to-edge), so keep the window fixed
 * and let each screen apply keyboard padding once.
 */
module.exports = function withKeyboardLayout(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const application = manifest.manifest.application?.[0];
    const activities = application?.activity ?? [];
    const mainActivity =
      activities.find((item) => item.$?.['android:name'] === '.MainActivity') ?? activities[0];
    if (mainActivity?.$) {
      mainActivity.$['android:windowSoftInputMode'] = 'adjustNothing';
    }
    return cfg;
  });
};
