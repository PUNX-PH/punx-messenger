# Releasing the Android app

## Signing

Release builds are signed from `android_app/android/key.properties`, which is
**gitignored** — it holds passwords and the path to a keystore that lives
outside this repo. Copy `key.properties.example` and fill it in.

```properties
storeFile=D:/WebProjects/Keys/punx-upload.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

**Without that file a release build fails.** It used to fall back to the debug
key, which installs fine and so hides the mistake: Play rejects a debug-signed
upload, and a debug-signed APK sideloaded to phones can never be updated by the
properly signed one (Android refuses a different signature, so people would have
to uninstall and lose their data). Debug builds (`flutter run`) never need the
file.

For a throwaway local release build, opt in explicitly:

```bash
ALLOW_DEBUG_SIGNED_RELEASE=1 flutter build apk --release
```

Not exercised against a real Gradle run when it was written (no Android SDK on
that machine) — if `flutter build apk --release` behaves unexpectedly, look at
`gradle.taskGraph.whenReady` in `android/app/build.gradle.kts` first.

Check which key an artefact actually carries rather than assuming:

```bash
unzip -l app-release.aab | grep META-INF
```

`ANDROIDD.RSA` is the debug key. Your own alias means it is signed for release.

### The keystore has no recovery path

Lose it and you can never update the app on Play again — a new key means a new
listing. It is not in this repo and must not be. Back it up somewhere durable,
with its password stored separately.

## Building

```bash
cd android_app
flutter build appbundle --release      # AAB, for Play
flutter build apk --release --split-per-abi   # APKs, for sideloading
```

The AAB bundles every ABI and Play serves each device the slice it needs. The
split APKs exist for handing someone a file directly:

| File | For |
|---|---|
| `app-arm64-v8a-release.apk` | any modern phone |
| `app-armeabi-v7a-release.apk` | older 32-bit devices |
| `app-x86_64-release.apk` | emulators (MuMu, Android Studio) |

Verify identity from the artefact, never from the config:

```bash
aapt dump badging app-arm64-v8a-release.apk | head -1
```

## Building on GitHub (no keystore on the machine)

`.github/workflows/android-release.yml` builds the signed `.aab` on a GitHub runner, so the keystore does not have
to be on the PC that builds. It is started **by hand**, and it is the only thing that ever uses the signing secrets.

**Once, from the PC that has the keystore** (the commands read the file and send it straight to GitHub; nothing is
printed, and the `gh` ones without a value ask for it, hidden):

```powershell
# the keystore (as text); adjust the path
[Convert]::ToBase64String([IO.File]::ReadAllBytes("D:\WebProjects\Keys\punx-upload.jks")) | gh secret set ANDROID_KEYSTORE_B64 --repo PUNX-PH/punx-messenger
gh secret set ANDROID_KEYSTORE_PASSWORD --repo PUNX-PH/punx-messenger   # asks for the value
gh secret set ANDROID_KEY_ALIAS --repo PUNX-PH/punx-messenger           # upload
gh secret set ANDROID_KEY_PASSWORD --repo PUNX-PH/punx-messenger        # asks for the value
```

Optional but worth it: tell the workflow which key you expect, so it refuses to build with any other. It is not a
secret (it is the fingerprint Play shows for your upload key, Play Console > Test and release > App signing):

```powershell
gh variable set ANDROID_UPLOAD_CERT_SHA1 --repo PUNX-PH/punx-messenger --body "AA:BB:CC:..."
```

**Each release:** GitHub > Actions > *Build Android release (Google Play bundle)* > Run workflow. Leave the build number
empty to use the one in `android_app/pubspec.yaml` (`version: 1.3.0+7`), or type a higher one (it must be higher than
the last on Play). Or:

```bash
gh workflow run android-release.yml --repo PUNX-PH/punx-messenger -f build_number=8
gh run watch --repo PUNX-PH/punx-messenger          # then:  gh run download <run id> --repo PUNX-PH/punx-messenger
```

The run checks, from the finished file, that it is **not** signed with the debug key (and, if the variable is set, that
it is signed with yours), writes the version and the certificate SHA-1 on the run's summary page, and keeps the file
as an artifact for **7 days** (the repository is public: anyone signed in to GitHub could download it, so it is not
kept longer; the bundle holds no secret, the keystore never leaves the runner and is deleted at the end).

**A test run that needs no secrets:** a pull request that changes the workflow file runs the whole pipeline with a
one-off key made on the runner (the same from *Run workflow* with "throwaway_key" ticked). Its file is named
`...-THROWAWAY-KEY-do-not-upload` and cannot go to Play.

**An APK to test on a phone:** the same run also builds `app-release.apk`, signed with the same upload key (the run
checks that both files carry the same certificate and not the debug key). It is a second artifact on the run, named
`plexus-android-<version>-build<N>-apk`; `gh run download <run id> --repo PUNX-PH/punx-messenger` fetches both. Enable
"install unknown apps" on the phone, copy the file over and open it. Play does not take an APK; upload the `.aab`.

Not exercised against the real keystore until the secrets are set and a manual run has been made: the first real run is
the first time the signed file exists. Check it as in "Signing" above (`unzip -l app-release.aab | grep META-INF`).

## ⚠️ Google Sign-In breaks on Play unless you add the SHA-1

This one is invisible until real users hit it: the build works, sideloading
works, and sign-in fails **only** for people who installed from Play.

Google Sign-In authorises against **package name + signing certificate**. With
Play App Signing, Google re-signs your upload with *their* key, so the
certificate users actually run is not the one you signed with.

After the first upload:

1. Play Console → your app → **Release → Setup → App integrity → App signing**
2. Copy the **SHA-1** under "App signing key certificate"
3. Firebase console → project `punx-msg` → the `com.punx.plexus` Android app →
   **Add fingerprint**

Add the **upload** key's SHA-1 there too, so locally-signed builds keep working.

`google-services.json` currently carries SHA-1
`12bf9945d20a10ead70ed2171954de3f38855eaf` — the **debug** key, which is why
sideloaded builds sign in today. Adding fingerprints in the console means
re-downloading `google-services.json` into `android_app/android/app/`.

## Versioning

`pubspec.yaml`'s `version: 1.0.0+1` drives both — `1.0.0` is `versionName`, `1`
is `versionCode`.

**Play requires a higher `versionCode` for every upload**, and it can never go
down. The name can stay the same across builds; the number cannot repeat.

Note that `--split-per-abi` offsets the code per ABI (arm64 becomes `2001`,
x86_64 `4001`), so a split APK will refuse to install over a universal one with
a lower number. That only affects sideloading; the AAB is unaffected.

## Order of operations for a first release

1. Generate the upload keystore (`keytool -genkey ... -alias upload`), outside
   the repo
2. Fill in `key.properties`
3. `flutter build appbundle --release`, and confirm it is not debug-signed
4. Play Console → Create app → upload to **Internal testing** first
5. Take the app-signing SHA-1 into Firebase (above) before anyone tries to sign
   in from Play
