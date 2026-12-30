const { withAppBuildGradle } = require("@expo/config-plugins");

/**
 * Emit one APK per ABI instead of a single universal APK.
 *
 * Measured on the previous universal release APK (77.9 MB): native libs
 * alone were 58.9 MB, with both arm64-v8a and x86_64 copies of every .so
 * (libreactnative, Hermes, Reanimated, MLKit barcode, ...). Real phones
 * are arm64-v8a; x86_64 exists only for the emulator. Splitting by ABI
 * ships each device exactly one copy of every library (~halves the
 * native payload per APK) and lets the release script publish a small
 * device APK plus a separate emulator APK.
 *
 * A second top-level `android {}` block is legal Gradle: the android
 * extension merges blocks within one build script.
 */
module.exports = function withAbiSplits(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language === "groovy") {
      cfg.modResults.contents += `
    // MediClarity (local plugin withAbiSplits): per-ABI APK splits.
    android {
        splits {
            abi {
                enable true
                reset()
                include "arm64-v8a", "x86_64"
                universalApk false
            }
        }
    }
`;
    }
    return cfg;
  });
};
