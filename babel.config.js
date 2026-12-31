const path = require('path')

const appSourceDir = path.join(__dirname, 'src') + path.sep

module.exports = function (api) {
  api.cache(true)

  return {
    presets: [
      [
        'babel-preset-expo',
        {
          'react-compiler': {
            sources: (filename) => filename.startsWith(appSourceDir),
          },
        },
      ],
    ],
    plugins: [
      './babel/lucide-imports',

      './babel/web-lazy-imports',
      'react-native-reanimated/plugin',
      '@hot-updater/expo/babel-plugin',
    ],
  }
}
