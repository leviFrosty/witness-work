# Uses the Google Publisher client already installed with fastlane. This is
# strictly a read: no Play edits, uploads, or production release operations.
require 'fileutils'
require 'tempfile'
require 'google/apis/androidpublisher_v3'
require 'googleauth'

package = 'com.leviwilkerson.jwtime'
abort 'Usage: download-play-apk.rb <versionCode>' unless ARGV.length == 1 && /\A[1-9]\d{0,9}\z/.match?(ARGV.first)
code = Integer(ARGV.first)
credentials = ENV.fetch('PLAY_STORE_JSON_KEY') { File.expand_path('~/.config/witnesswork/play-store.json') }
publisher = Google::Apis::AndroidpublisherV3::AndroidPublisherService.new
publisher.authorization = File.open(credentials) do |key|
  Google::Auth::ServiceAccountCredentials.make_creds(
    json_key_io: key, scope: 'https://www.googleapis.com/auth/androidpublisher'
  )
end

# Never guess which artifact to distribute after a signing-key rotation
# or if Play advertises a separate set without automatic protection.
sets = publisher.list_generatedapks(package, code).generated_apks
abort 'Expected one Google Play signing key' unless sets&.length == 1
artifacts = sets.first
if artifacts.unprotected_generated_split_apks&.any? || artifacts.unprotected_generated_standalone_apks&.any?
  abort 'Automatic protection detected. Obtain a universal APK without installer checks in Play Console.'
end
id = artifacts.generated_universal_apk&.download_id
abort "No universal APK available for version code #{code}" unless id

directory = File.expand_path("../.asc/android/#{code}", __dir__)
FileUtils.mkdir_p(directory, mode: 0700)
destination = File.join(directory, 'WitnessWork.apk')
abort "Already downloaded: #{destination}" if File.exist?(destination)
Tempfile.create(['play-', '.apk'], directory) do |file|
  file.binmode
  publisher.download_generatedapk(package, code, id, download_dest: file)
  file.flush
  file.rewind
  abort 'Expected APK bytes' unless file.read(4) == "PK\x03\x04"
  File.link(file.path, destination)
end
puts destination
