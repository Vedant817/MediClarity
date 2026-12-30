const { withAppBuildGradle } = require("@expo/config-plugins");

/**
 * Release-size optimizations applied at prebuild (measured, 2026-12-31):
 *
 * 1. Per-ABI APK splits. The universal release APK was 77.9 MB with both
 *    arm64-v8a and x86_64 copies of every native lib (58.9 MB of lib/).
 *    Splitting ships each device exactly one ABI copy; the release
 *    script publishes the arm64 APK as the shareable artifact plus the
 *    x86_64 emulator APK alongside (arm64 measured 45.1 MiB after split).
 *
 * 2. MLKit barcode exclusion. `barcodeScannerEnabled: false` in app.json
 *    does NOT remove the scanner on SDK 58: expo-camera is consumed as a
 *    published Maven artifact (host.exp.exponent:expo.modules.camera),
 *    whose static module metadata always carries
 *    play-services-code-scanner + barcode-scanning as runtime deps, so
 *    libbarhopper_v3.so (4.95 MB arm64 / 5.91 MB x86_64) shipped unused —
 *    no app code performs barcode scanning. Excluding both modules at
 *    app level removes them (and the .so) from the runtime graph;
 *    verified via `:app:dependencies --configuration
 *    releaseRuntimeClasspath` before rebuilding. expo-camera only loads
 *    MLKit barcode classes when scanning is requested, which this app
 *    never does.
 *
 * A second top-level `android {}` block is legal Gradle: the android
 * extension merges blocks within one build script.
 */
module.exports = function withReleaseSizeOpts(config) {
  return withAppBuildGradle(config, (cfg) => {
    // Fail loudly instead of silently shipping the universal APK: SDK 58
    // generates Groovy by default, so a non-Groovy file means the template
    // changed underneath us and the blocks must be re-expressed.
    if (cfg.modResults.language !== "groovy") {
      throw new Error(
        `withReleaseSizeOpts: expected Groovy app/build.gradle, got "${cfg.modResults.language}". ` +
          "Release size options are not applied; update this plugin for the new template instead of shipping a universal APK.",
      );
    }
    if (!cfg.modResults.contents.includes("withReleaseSizeOpts")) {
      cfg.modResults.contents += `
    // MediClarity (local plugin withReleaseSizeOpts): per-ABI APK splits.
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

    // MediClarity (local plugin withReleaseSizeOpts): drop the unused MLKit
    // barcode scanner modules (see plugin header for why app-level excludes
    // are required on SDK 58 published artifacts).
    configurations.configureEach {
        exclude group: "com.google.android.gms", module: "play-services-code-scanner"
        exclude group: "com.google.mlkit", module: "barcode-scanning"
    }
`;
    }
    return cfg;
  });
};
