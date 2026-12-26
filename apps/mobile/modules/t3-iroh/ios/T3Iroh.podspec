Pod::Spec.new do |s|
  s.name = 'T3Iroh'
  s.version = '1.0.0'
  s.summary = 'Native device connections for EDoc 3T.'
  s.author = 'edoc-3t'
  s.homepage = 'https://github.com/edoc-3t/t3code'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  if File.directory?(File.join(__dir__, 'EdocIroh.xcframework'))
    s.vendored_frameworks = 'EdocIroh.xcframework'
    s.frameworks = 'Security', 'SystemConfiguration'
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) EDOC_IROH' }
  end
end
