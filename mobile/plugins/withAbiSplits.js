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
    // Fail loudly instead of silently shipping the universal APK: SDK 58
    // generates Groovy by default, so a non-Groovy file means the template
    // changed underneath us and the splits block must be re-expressed.
    if (cfg.modResults.language !== "groovy") {
      throw new Error(
        `withAbiSplits: expected Groovy app/build.gradle, got "${cfg.modResults.language}". ` +
          "Per-ABI splits are not applied; update this plugin for the new template instead of shipping a universal APK.",
      );
    }
    if (!cfg.modResults.contents.includes("withAbiSplits")) {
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
