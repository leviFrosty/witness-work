require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |spec|
  spec.name = 'PixelLight'
  spec.version = package['version']
  spec.summary = package['description']
  spec.license = 'MIT'
  spec.author = 'Levi Wilkerson'
  spec.homepage = 'https://github.com/leviFrosty/witness-work'
  spec.platforms = { :ios => '16.4' }
  spec.swift_version = '5.9'
  spec.source = { git: '' }
  spec.static_framework = true
  spec.dependency 'ExpoModulesCore'
  spec.frameworks = 'Metal', 'MetalKit'
  spec.source_files = '**/*.swift'
end
