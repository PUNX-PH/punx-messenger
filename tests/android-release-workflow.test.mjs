// The workflow that builds the signed Google Play bundle (.github/workflows/android-release.yml) handles the
// release key, and the repository is public. These pin the rules that keep the key safe and the file honest.
//
//   node --test tests/android-release-workflow.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const wf = read('.github/workflows/android-release.yml')
const code = wf.split('\n').filter(l => !/^\s*#/.test(l)).join('\n') // without the comment lines
const lines = code.split('\n')

test('it is started by hand, and a pull request can only reach it when the file itself changes', () => {
  const on = code.slice(code.indexOf('\non:'), code.indexOf('\npermissions:'))
  assert.match(on, /workflow_dispatch:/)
  assert.match(on, /pull_request:\n\s+paths:\n\s+- '\.github\/workflows\/android-release\.yml'\n/)
  assert.ok(!/\bpush:/.test(on), 'no push trigger')
  assert.ok(!/pull_request_target/.test(code), 'never pull_request_target (it runs with secrets)')
  assert.ok(!/\bschedule:/.test(on) && !/\bworkflow_run:/.test(on) && !/\brelease:/.test(on))
})

test('the job can only read the repository', () => {
  assert.match(code, /\npermissions:\n  contents: read\n/)
  assert.ok(!/(contents|packages|actions|id-token|pull-requests): *write/.test(code))
})

test('every use of a secret is guarded: only a manual run loads it, a pull request gets empty values', () => {
  const uses = lines.filter(l => /secrets\./.test(l))
  assert.equal(uses.length, 4, 'exactly the four signing secrets')
  for (const l of uses) assert.match(l, /github\.event_name == 'workflow_dispatch' && secrets\.ANDROID_[A-Z0-9_]+ \|\| ''/, l)
  assert.deepEqual(
    uses.map(l => /secrets\.(ANDROID_[A-Z0-9_]+)/.exec(l)[1]).sort(),
    ['ANDROID_KEYSTORE_B64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'],
  )
  assert.ok(!/secrets\.GITHUB_TOKEN|secrets\[|toJSON\(secrets|secrets: inherit/.test(code))
})

test('a pull request always builds with the one-off key, a manual run only when asked', () => {
  assert.ok(code.includes("THROWAWAY: ${{ github.event_name == 'pull_request' || inputs.throwaway_key }}"))
  assert.match(code, /throwaway_key:[\s\S]*?type: boolean[\s\S]*?default: false/)
})

test('the one-off key is made on the runner, masked, and marked in its own name', () => {
  assert.ok(code.includes('keytool -genkeypair'))
  assert.ok(code.includes('::add-mask::$KEYSTORE_PASSWORD'))
  assert.ok(code.includes('CN=THROWAWAY TEST KEY'))
  assert.ok(code.includes('-THROWAWAY-KEY-do-not-upload'))
})

test('the signing secrets are never printed or traced', () => {
  assert.ok(!/\bset +-[a-zA-Z]*x|set +-o +xtrace|bash +-[a-zA-Z]*x|\bxtrace\b/.test(code), 'no shell tracing (set -x, also inside -euxo)')
  // the only thing echoed that names a secret is the instruction to hide it
  for (const l of lines) {
    // (a reference to the value, $NAME or ${NAME}; the bare name in a message is fine)
    if (/\becho\b/.test(l) && /\$\{?(KEYSTORE_PASSWORD|KEY_PASSWORD|KEYSTORE_B64|KEY_ALIAS)\b|\$\{!v/.test(l)) {
      assert.ok(/echo "::add-mask::\$KEYSTORE_PASSWORD"/.test(l), 'echoes a secret: ' + l)
    }
    assert.ok(!/\b(cat|tee|less|head|tail|od|xxd|base64 [^-]*)\b[^\n]*(key\.properties|\$STORE|upload\.jks)/.test(l) || /--decode/.test(l), 'prints the key: ' + l)
  }
})

test('a password with a backslash is escaped for the properties file (checked against Java\'s own parser by hand; pinned here)', () => {
  assert.ok(code.includes("esc() { printf '%s' \"${1//\\\\/\\\\\\\\}\"; }"))
  for (const k of ['storePassword', 'keyAlias', 'keyPassword']) assert.ok(code.includes(`printf '${k}=%s\\n' "$(esc `), k)
  assert.ok(code.includes("printf 'storeFile=%s\\n' \"$STORE\""))
})

test('without a secret the real run stops and says which, and a blank keystore stops it', () => {
  assert.ok(code.includes('for v in KEYSTORE_B64 KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD; do'))
  assert.ok(code.includes('::error::The secret ANDROID_$v is not set'))
  assert.ok(code.includes('test -s "$STORE" ||'))
})

test('the file that comes out is checked: signed, not with the debug key, and with the key that was meant', () => {
  assert.ok(code.includes('jarsigner -verify "$AAB"'))
  assert.ok(code.includes('keytool -printcert -jarfile "$AAB"'))
  assert.ok(code.includes('grep -qi "Android Debug"'))
  assert.ok(code.includes('grep -q "THROWAWAY TEST KEY" "$RUNNER_TEMP/cert.txt" ||'), 'a test bundle must carry the one-off key')
  assert.ok(code.includes('UPLOAD_SHA1: ${{ vars.ANDROID_UPLOAD_CERT_SHA1 }}'), 'the optional expected fingerprint is a variable, not a secret')
  assert.ok(code.includes('::error::Signed with a key whose SHA-1 is'))
})

test('nothing from the outside is pasted into a shell command (the build number goes through an environment variable, and is checked to be digits)', () => {
  const runs = code.split(/\n\s+run: /).slice(1)
  for (const r of runs) {
    const block = r.split(/\n      - /)[0]
    const bad = block.match(/\$\{\{ *(inputs|github\.event|github\.head_ref)[^}]*\}\}/)
    assert.equal(bad, null, 'no ${{ }} of an input in a run step: ' + (bad && bad[0]))
  }
  assert.ok(code.includes('BUILD_NUMBER: ${{ inputs.build_number }}'))
  assert.ok(code.includes("case \"$BUILD_NUMBER\" in (*[!0-9]*|'')"))
})

test('it builds the way the project is checked: the pinned Flutter version, Java 17, the release bundle', () => {
  const ci = read('.github/workflows/ci.yml')
  const pinned = /flutter-version: (\d+\.\d+\.\d+)/.exec(ci)[1]
  assert.ok(code.includes(`flutter-version: ${pinned}`), 'the same Flutter as ci.yml: ' + pinned)
  assert.ok(code.includes('java-version: 17'))
  assert.ok(code.includes('flutter build appbundle --release $ARGS'))
  assert.ok(code.includes('--build-number=$BUILD_NUMBER'))
  assert.match(code, /working-directory: android_app/)
})

test('it also builds a release APK for testing, signed with the same key as the bundle and never the debug key', () => {
  assert.ok(code.includes('flutter build apk --release $ARGS'))
  assert.ok(code.includes('app/outputs/flutter-apk/app-release.apk'))
  assert.ok(code.includes('apksigner'))
  assert.ok(code.includes('"$apk_sha1" != "$aab_sha1"'), 'the two files must carry the same certificate')
  assert.ok(code.includes('::error::The APK is signed with the Android DEBUG key.'))
  assert.ok(code.includes('name: ${{ steps.name.outputs.artifact }}-apk'))
  // the APK is built after the bundle and checked before it is uploaded
  assert.ok(code.indexOf('flutter build appbundle') < code.indexOf('flutter build apk'))
  assert.ok(code.indexOf('- name: Check the APK signature') < code.lastIndexOf('actions/upload-artifact@v4'))
  assert.ok(/rm -f android\/key\.properties[^\n]*apkcert\.txt/.test(code), 'the temp file goes too')
})

test('the file is kept 7 days (the repository is public) and a missing file is an error', () => {
  assert.match(code, /actions\/upload-artifact@v4/)
  assert.match(code, /retention-days: 7\b/)
  assert.match(code, /if-no-files-found: error/)
})

test('the key is removed at the end, whatever happened', () => {
  const i = code.indexOf('- name: Remove the key')
  assert.ok(i > 0)
  const tail = code.slice(i)
  assert.match(tail, /if: always\(\)/)
  assert.match(tail, /rm -f android\/key\.properties "\$RUNNER_TEMP\/upload\.jks"/)
  assert.ok(code.lastIndexOf('- name:') === i || code.lastIndexOf('- uses:') < i, 'it is the last step')
})

test('the Gradle file still refuses a release without key.properties, and the properties file is ignored by git', () => {
  const g = read('android_app/android/app/build.gradle.kts')
  assert.ok(g.includes('rootProject.file("key.properties")'))
  assert.ok(g.includes('keystoreProperties.getProperty("storeFile")'))
  assert.match(read('android_app/android/.gitignore'), /^key\.properties$/m)
})

test('the docs name the same four secrets, the variable and the workflow file', () => {
  const d = read('docs/RELEASE.md')
  for (const n of ['ANDROID_KEYSTORE_B64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD', 'ANDROID_UPLOAD_CERT_SHA1', 'android-release.yml']) {
    assert.ok(d.includes(n), n)
    assert.ok(wf.includes(n) || n === 'android-release.yml', n + ' in the workflow')
  }
})
