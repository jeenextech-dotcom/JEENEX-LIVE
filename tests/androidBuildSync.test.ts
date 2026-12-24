import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const sha256 = (filePath: string) =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

const listAssets = (root: string) => {
  const dir = path.join(root, 'assets');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
    .sort();
};

test('GitHub Actions Android workflow cleans stale assets/APKs, verifies parity, tags artifacts with commit SHA, and only uploads on success', () => {
  const workflow = fs.readFileSync(
    path.join(process.cwd(), '.github/workflows/build-android-apk.yml'),
    'utf8'
  );

  // Records commit SHA into env and logs
  assert.match(workflow, /SHORT_SHA="\$\{GITHUB_SHA::7\}"/);
  assert.match(workflow, /echo "SHORT_SHA=\$\{SHORT_SHA\}" >> "\$GITHUB_ENV"/);
  assert.match(workflow, /Commit SHA: \$\{GITHUB_SHA\}/);

  // Cleans stale dist, Android public assets, and prior APK output dirs before build/sync
  assert.match(
    workflow,
    /rm -rf dist android\/app\/src\/main\/assets\/public android\/app\/build\/outputs\/apk\/debug android\/app\/build\/outputs\/apk\/release/
  );
  assert.match(workflow, /rm -rf android\/app\/src\/main\/assets\/public\s+npx cap sync android/);

  // Verifies exact dist -> Android parity after sync
  assert.match(workflow, /Verify Android synced assets match dist bundle/);
  assert.match(workflow, /sha256\(distIndex\) !== sha256\(androidIndex\)/);
  assert.match(workflow, /JSON\.stringify\(distFiles\) !== JSON\.stringify\(androidFiles\)/);

  // Guards APK uploads with success() and cleans output dir before Gradle runs
  assert.match(workflow, /rm -rf app\/build\/outputs\/apk\/debug/);
  assert.match(workflow, /rm -rf app\/build\/outputs\/apk\/release/);
  assert.match(
    workflow,
    /name: Upload Debug APK artifact\s+if: success\(\)/
  );
  assert.match(
    workflow,
    /name: Upload Signed Release APK artifact\s+if: success\(\) && steps\.release_build\.outputs\.signed == 'true'/
  );

  // Includes Git commit SHA in artifact names
  assert.match(
    workflow,
    /name: JEENEX-LIVE-Android-Debug-APK-\$\{\{ env\.SHORT_SHA \}\}-run\$\{\{ github\.run_number \}\}/
  );
  assert.match(
    workflow,
    /name: JEENEX-LIVE-Android-Release-APK-\$\{\{ env\.SHORT_SHA \}\}-run\$\{\{ github\.run_number \}\}/
  );
});

test('Local android/app/src/main/assets/public matches latest dist bundle exactly with no stale assets', () => {
  const distDir = path.join(process.cwd(), 'dist');
  const androidDir = path.join(process.cwd(), 'android/app/src/main/assets/public');

  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html missing');
  assert.ok(
    fs.existsSync(path.join(androidDir, 'index.html')),
    'android/app/src/main/assets/public/index.html missing'
  );
  assert.equal(
    sha256(path.join(distDir, 'index.html')),
    sha256(path.join(androidDir, 'index.html')),
    'Android index.html does not match dist/index.html'
  );

  const distFiles = listAssets(distDir);
  const androidFiles = listAssets(androidDir);
  assert.ok(distFiles.length > 0, 'dist/assets should contain JS/CSS bundles');
  assert.deepEqual(
    androidFiles,
    distFiles,
    'Android assets list must match dist/assets exactly (no stale bundles)'
  );

  for (const file of distFiles) {
    assert.equal(
      sha256(path.join(distDir, 'assets', file)),
      sha256(path.join(androidDir, 'assets', file)),
      `SHA-256 mismatch for ${file}`
    );
  }

  // Verify root capacitor.config.json allowNavigation hosts are synced to Android
  const rootCfg = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'capacitor.config.json'), 'utf8')
  ) as {server?: {allowNavigation?: string[]}};
  const androidCfg = JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), 'android/app/src/main/assets/capacitor.config.json'),
      'utf8'
    )
  ) as {server?: {allowNavigation?: string[]}};
  assert.deepEqual(
    androidCfg.server?.allowNavigation,
    rootCfg.server?.allowNavigation,
    'Android capacitor.config.json allowNavigation is out of sync'
  );
});
