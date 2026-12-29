// babel-preset-expo (SDK 58) auto-adds the react-native-worklets plugin
// when react-native-worklets is installed; Reanimated 4 needs it last
// behind the preset, which the preset already guarantees.
module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
  };
};
