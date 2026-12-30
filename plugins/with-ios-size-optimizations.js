const fs = require('node:fs')
const path = require('node:path')
const {
  withDangerousMod,
  withPodfileProperties,
  withXcodeProject,
} = require('@expo/config-plugins')

const PODFILE_MARKER = '# with-ios-size-optimizations'

const PODFILE_SNIPPET = `
    ${PODFILE_MARKER}
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        next unless build_config.name == 'Release'
        build_config.build_settings['SWIFT_OPTIMIZATION_LEVEL'] = '-Osize'
        build_config.build_settings['DEAD_CODE_STRIPPING'] = 'YES'
        build_config.build_settings['STRIP_SWIFT_SYMBOLS'] = 'YES'
        build_config.build_settings['DEPLOYMENT_POSTPROCESSING'] = 'YES'
        build_config.build_settings['STRIP_INSTALLED_PRODUCT'] = 'YES'
      end
    end
`

function patchPodfile(contents) {
  if (contents.includes(PODFILE_MARKER)) return contents
  const postInstallMatch = contents.match(/post_install\s+do\s+\|installer\|/)
  if (!postInstallMatch) return contents
  const insertAt = postInstallMatch.index + postInstallMatch[0].length
  return (
    contents.slice(0, insertAt) + PODFILE_SNIPPET + contents.slice(insertAt)
  )
}

function patchXcodeProject(project) {
  const configs = project.pbxXCBuildConfigurationSection()
  for (const key of Object.keys(configs)) {
    const entry = configs[key]
    if (!entry || typeof entry !== 'object' || entry.name !== 'Release')
      continue
    const settings = entry.buildSettings
    if (!settings) continue
    settings.SWIFT_OPTIMIZATION_LEVEL = '"-Osize"'
    settings.DEAD_CODE_STRIPPING = 'YES'
    settings.STRIP_SWIFT_SYMBOLS = 'YES'
    settings.DEPLOYMENT_POSTPROCESSING = 'YES'
    settings.STRIP_INSTALLED_PRODUCT = 'YES'
  }
}

module.exports = function withIosSizeOptimizations(config) {
  config = withPodfileProperties(config, (mod) => {
    mod.modResults['expo.camera.barcode-scanner-enabled'] = 'false'
    return mod
  })

  config = withXcodeProject(config, (mod) => {
    patchXcodeProject(mod.modResults)
    return mod
  })

  config = withDangerousMod(config, [
    'ios',
    async (mod) => {
      const podfilePath = path.join(
        mod.modRequest.platformProjectRoot,
        'Podfile'
      )
      if (fs.existsSync(podfilePath)) {
        const contents = fs.readFileSync(podfilePath, 'utf8')
        const updated = patchPodfile(contents)
        if (updated !== contents) fs.writeFileSync(podfilePath, updated)
      }
      return mod
    },
  ])

  return config
}

module.exports.patchPodfile = patchPodfile
module.exports.patchXcodeProject = patchXcodeProject
