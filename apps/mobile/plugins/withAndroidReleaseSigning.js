const { withAppBuildGradle } = require('expo/config-plugins');

module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    const gradle = cfg.modResults;
    const line = 'apply from: "../../plugins/release-signing.gradle"';
    if (!gradle.contents.includes(line)) {
      gradle.contents += `\n${line}\n`;
    }
    return cfg;
  });
};
