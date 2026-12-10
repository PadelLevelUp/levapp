---
id: mobile.android-play-bundle
status: implementing
depends_on: [mobile.release-build-target, mobile.android-runtime]
serves: [P-MOBILE-2]
governed_by: []
---

# mobile.android-play-bundle

### Intent
PAD-355. Google Play takes an Android App Bundle (AAB), signed with the owner's upload key; Play
App Signing then re-signs it for devices. Until now the only Android build was the CI emulator
APK (PAD-297): signed with the Expo template's debug key, pointing at the runner, cleartext
allowed. This leaf adds the store build on the same GitHub runner, with no keystore and no
Firebase file ever committed. A bundle that is not fit for Play says so in its name.

### Entities
- **READS:** `android-build.yaml` (the `aab` job), `release-targets.json`,
  `scripts/verify-release-bundle.mjs`, `scripts/verify-play-bundle.mjs`, `app.json` (`expo.version`, `expo.android.versionCode`),
  the GitHub secrets `ANDROID_UPLOAD_KEYSTORE_BASE64`, `ANDROID_UPLOAD_STORE_PASSWORD`,
  `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD` and `GOOGLE_SERVICES_JSON_BASE64`.
- **WRITES:** the workflow artefact (the `.aab`), the run's step summary.
- **CREATES:** the config plugins `plugins/with-release-signing.js` (pure half
  `release-signing-gradle.js`) and `plugins/with-google-services.js` (pure half
  `google-services-path.js`).

### Rules

#### The signing config
1. **The upload key is read at Gradle time, never written into a file.** `with-release-signing`
   adds a `release` signing config to `app/build.gradle` whose store file, store password, key
   alias and key password are `System.getenv("LEVAPP_UPLOAD_STORE_FILE")`,
   `…_STORE_PASSWORD`, `…_KEY_ALIAS` and `…_KEY_PASSWORD`. The `release` build type uses it when
   `LEVAPP_UPLOAD_STORE_FILE` is set and the template's debug config otherwise, so the emulator
   APK (no variables) builds exactly as before. The `debug` build type and debug config are not
   touched. The plugin is idempotent (marker `// PAD-355: upload-key signing`) and fails the
   prebuild if the template's `signingConfigs` / `release` shape is not the one it knows.
2. **No key is generated or committed by the code.** The owner makes the upload key with
   `keytool` and stores it as the four `ANDROID_UPLOAD_*` secrets; the steps are in an owner
   handoff, not in the repository.

#### The bundle job
3. **When it runs.** `workflow_dispatch` with `aab: true`, and a pull request into `staging` that
   changes `android-build.yaml`, `frontend/apps/mobile/plugins/**` or `frontend/apps/mobile/app.json`
   (path filter inside the job; otherwise the job does nothing and succeeds). Never on the
   schedule. A dispatch with `aab: true` skips the `apk` job, and with it the Maestro matrix and
   the lane check.
4. **A store build.** The prebuild runs without `LEVAPP_CI_APK`, and the job fails if the
   manifest carries `usesCleartextTraffic` or if `app/build.gradle` lacks rule 1's marker.
   `EXPO_PUBLIC_API_URL` is the `target` input's URL from `release-targets.json` (`production`
   by default; a pull request always builds `production`). `gradlew bundleRelease` builds all
   four ABIs (no `reactNativeArchitectures` override).
5. **The bundled JS is checked against its target.** `base/assets/index.android.bundle` is read
   out of the `.aab` and passed to `verify-release-bundle.mjs` with the target, the same check an
   iOS archive passes (`mobile.release-build-target` rule 4). A failure stops the job before any
   artefact is uploaded.
6. **versionCode.** A dispatch's `version_code` input, when given, must be a positive integer
   of at most nine digits and replaces `expo.android.versionCode` before the prebuild; anything
   else fails the job. Empty keeps `app.json`'s value.

#### Signed or not, and saying so
7. **The upload key only on a dispatch.** The keystore is decoded to a temp file, and the four
   `LEVAPP_UPLOAD_*` variables set, only on `workflow_dispatch` and only when all four secrets
   are present. A pull request never signs with it. `require_upload_key: true` fails the job
   when they are not all present. The temp keystore and Firebase file are removed at the end
   of the job, whatever its result.
8. **The artefact's name says what it is.** Upload-signed: `levapp-android-aab-<version>-<versionCode>`.
   Debug-signed: `levapp-android-aab-NOT-FOR-PLAY-debug-signed`. The step summary states the
   same thing, the signer (`keytool -printcert -jarfile`) with its SHA-256, the version, the API
   target, whether FCM was configured, and the file's sha256.
9. **A bundle meant to be upload-signed is never debug-signed.** If the job signed with the
   upload key and the bundle's signer is `Android Debug`, the job fails.

#### Firebase
10. **FCM follows `messaging.push-notifications` rule 11(e).** When `GOOGLE_SERVICES_JSON_BASE64`
    is set, the job writes it to a temp file and prebuilds with `LEVAPP_ANDROID_FCM=1` and
    `GOOGLE_SERVICES_JSON=<that file>`; otherwise the bundle has no Firebase config.

#### What Google Play requires of the bundle
11. **A bundle meant for Play carries the Firebase config.** `require_upload_key: true` also fails
    the job when `GOOGLE_SERVICES_JSON_BASE64` is not set: a bundle signed for Play with no
    Firebase config would reach phones with push notifications that can never arrive.
12. **The built bundle is read, not trusted.** After the build, the job reads the bundle's own
    manifest (`base/manifest/AndroidManifest.xml`) and fails when its target API level is below
    the level Google Play requires of new apps and updates (36 since 31 Aug 2026; the job's
    `PLAY_MIN_TARGET_SDK`), or when it asks for the advertising ID permission
    (`com.google.android.gms.permission.AD_ID`): the Play declaration says the app uses none, and
    a library can add the permission without any change to our code.
13. **16 KB memory pages.** Every native library of the 64-bit ABIs (`arm64-v8a`, `x86_64`) in
    the bundle has all its LOAD segments aligned to 16 KB; one that is not, or that cannot be
    read as a 64-bit ELF file, fails the job. The 32-bit ABIs are not checked. The step summary
    states the target API level and the number of libraries checked.

### Acceptance Criteria

#### MOBILE-ANDROID-PLAY-BUNDLE-1: Release signing reads the environment
- **Given** the Expo SDK 54 template's `app/build.gradle`
- **When** `applyReleaseSigning` runs on it
- **Then** a `release` signing config reads the four `LEVAPP_UPLOAD_*` variables, the `release`
  build type picks `signingConfigs.release` only when `LEVAPP_UPLOAD_STORE_FILE` is set, the only
  literal store password is the template's `'android'`, and a second run changes nothing

#### MOBILE-ANDROID-PLAY-BUNDLE-2: An unknown template shape stops the prebuild
- **Given** an `app/build.gradle` whose `release` build type has no `signingConfig signingConfigs.debug`
- **When** `applyReleaseSigning` runs on it
- **Then** it throws an error naming `with-release-signing`

#### MOBILE-ANDROID-PLAY-BUNDLE-3: A dispatch for Play builds only the bundle
- **Given** `android-build.yaml`
- **When** it is read
- **Then** the `apk` job is skipped on a `workflow_dispatch` with `aab`, the `aab` job runs on
  `pull_request` and on a dispatch with `aab` and never on `schedule`, and its `bundleRelease`
  step has no `reactNativeArchitectures` override

#### MOBILE-ANDROID-PLAY-BUNDLE-4: The upload key never reaches a pull request
- **Given** the `aab` job
- **When** its secrets step is read
- **Then** the keystore is decoded only under `GITHUB_EVENT_NAME = workflow_dispatch`, and no
  `run:` script splices `${{ secrets.* }}` or `${{ inputs.* }}`

#### MOBILE-ANDROID-PLAY-BUNDLE-5: The name says NOT-FOR-PLAY
- **Given** a run with no upload key
- **When** the bundle is summarised
- **Then** the artefact is `levapp-android-aab-NOT-FOR-PLAY-debug-signed`; with the key it is
  `levapp-android-aab-<version>-<versionCode>`, and a debug signer on it fails the job

#### MOBILE-ANDROID-PLAY-BUNDLE-6: A store bundle never allows cleartext traffic (rule 4)
- **Given** the Android prebuild, with `LEVAPP_CI_APK` set to `1`, set to anything else, and unset
- **When** the manifest is written
- **Then** only `LEVAPP_CI_APK=1` adds `android:usesCleartextTraffic="true"`; otherwise the manifest is left as it was
- **And** the workflow's bundle job runs its prebuild without `LEVAPP_CI_APK`, and checks the manifest for cleartext traffic and for the signing marker
test: `backend/padel_app/tests/test_pad355_android_play_bundle.py` › `test_the_store_prebuild_has_no_ci_flag_and_is_checked` (+4 more)

#### MOBILE-ANDROID-PLAY-BUNDLE-7: A bundle meant for Play is never built without the Firebase config (rule 11)
- **Given** a dispatch with `require_upload_key: true`
- **When** the secrets step runs with the four upload-key secrets set and `GOOGLE_SERVICES_JSON_BASE64` not set
- **Then** the job fails there, before the prebuild, and names the missing secret
- **And** without `require_upload_key` the same run still builds, as a bundle with no Firebase config
test: `backend/padel_app/tests/test_pad355_android_play_bundle.py` › `test_a_bundle_meant_for_play_requires_the_firebase_config`

#### MOBILE-ANDROID-PLAY-BUNDLE-8: The bundle's own manifest meets Play's target level and asks for no advertising ID (rule 12)
- **Given** a built bundle's manifest
- **When** the Play check reads it
- **Then** a target API level below the required one, or none, fails; the advertising ID permission fails; otherwise it passes and reports package, version, SDK levels and permissions
- **And** the workflow's bundle job runs that check on the built `.aab`, on pull requests and dispatches alike, before the artefact is uploaded
test: `frontend/apps/mobile/src/lib/play-bundle-check.test.ts` › `[MOBILE-ANDROID-PLAY-BUNDLE-8] fails a target below the requirement, a missing target, and the advertising ID permission` (+2 more); `backend/padel_app/tests/test_pad355_android_play_bundle.py` › `test_the_built_bundle_is_checked_against_play_requirements`

#### MOBILE-ANDROID-PLAY-BUNDLE-9: Every 64-bit native library supports 16 KB pages (rule 13)
- **Given** the native libraries of a built bundle
- **When** the Play check reads them
- **Then** an `arm64-v8a` or `x86_64` library with a LOAD segment aligned to less than 16 KB fails, as does one that is not a 64-bit ELF file, and a bundle with no library for one of those ABIs
- **And** libraries of the 32-bit ABIs are ignored
test: `frontend/apps/mobile/src/lib/play-bundle-check.test.ts` › `[MOBILE-ANDROID-PLAY-BUNDLE-9] fails a 64-bit library aligned to 4 KB, ignores 32-bit ABIs, and fails when a 64-bit ABI is missing or unreadable` (+1 more)

### Notes
- Play App Signing: Google holds the app signing key; the upload key only proves the upload. A
  lost upload key is reset through Play Console support, not by re-publishing.
- First upload: the owner creates the app in Play Console (D-U-N-S on file, 2026-10-30) and
  uploads the first signed bundle by hand; automating the upload (Play Developer API) is a
  later ticket.
- OPEN: none.
