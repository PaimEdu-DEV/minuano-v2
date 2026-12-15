// Gera o APK do óculos (kit/apk/TeknikeVR.apk) — depois `npm run kit` coloca o APK no kit.
//   npm run apk
// Ferramentas em tools/ (fora do git): tools/jdk (OpenJDK 17) e tools/android-sdk (build-tools 34, android-32).
// A chave de assinatura fica em certs/apk.keystore: GUARDE-A — atualizações do APK precisam da mesma chave.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const T = path.join(root, 'tools'), BT = path.join(T, 'android-sdk', 'build-tools', '34.0.0');
const JAR = path.join(T, 'android-sdk', 'platforms', 'android-32', 'android.jar');
const bin = (n) => path.join(T, 'jdk', 'bin', n);
const env = { ...process.env, JAVA_HOME: path.join(T, 'jdk'), PATH: `${path.join(T, 'jdk', 'bin')};${process.env.PATH}` };
const run = (cmd, args) => execFileSync(cmd, args, { env, stdio: 'inherit', shell: cmd.endsWith('.bat') });
const src = path.join(root, 'kit', 'apk'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teknike-apk-'));
const KS = path.join(root, 'certs', 'apk.keystore'), PASS = 'teknikevr';
const version = Math.floor(Date.now() / 60000) % 2000000000;   // versionCode crescente: reinstalar por cima

fs.mkdirSync(path.join(tmp, 'res', 'mipmap'), { recursive: true });
fs.copyFileSync(path.join(root, 'public', 'brand', 'teknike-simbolo.png'), path.join(tmp, 'res', 'mipmap', 'ic.png'));
run(path.join(BT, 'aapt2.exe'), ['compile', '-o', path.join(tmp, 'res.zip'), '--dir', path.join(tmp, 'res')]);
run(path.join(BT, 'aapt2.exe'), ['link', '-o', path.join(tmp, 'base.apk'), '-I', JAR, '--manifest', path.join(src, 'AndroidManifest.xml'),
  '--min-sdk-version', '29', '--target-sdk-version', '28', '--version-code', String(version), '--version-name', '1.0', path.join(tmp, 'res.zip')]);
run(bin('javac.exe'), ['-source', '8', '-target', '8', '-nowarn', '-cp', JAR, '-d', path.join(tmp, 'classes'), path.join(src, 'Main.java'), path.join(src, 'Ponte.java')]);
fs.mkdirSync(path.join(tmp, 'dex'));
run(path.join(BT, 'd8.bat'), ['--lib', JAR, '--min-api', '29', '--output', path.join(tmp, 'dex'), ...fs.readdirSync(path.join(tmp, 'classes', 'com', 'teknike', 'vr')).map((f) => path.join(tmp, 'classes', 'com', 'teknike', 'vr', f))]);
run(bin('jar.exe'), ['uf', path.join(tmp, 'base.apk'), '-C', path.join(tmp, 'dex'), 'classes.dex']);
run(path.join(BT, 'zipalign.exe'), ['-f', '4', path.join(tmp, 'base.apk'), path.join(tmp, 'aligned.apk')]);
if (!fs.existsSync(KS)) {
  fs.mkdirSync(path.dirname(KS), { recursive: true });
  run(bin('keytool.exe'), ['-genkeypair', '-keystore', KS, '-storepass', PASS, '-keypass', PASS, '-alias', 'teknike', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Teknike VR, O=Teknike, C=BR']);
}
const out = path.join(src, 'TeknikeVR.apk');
run(path.join(BT, 'apksigner.bat'), ['sign', '--v4-signing-enabled', 'false', '--ks', KS, '--ks-pass', `pass:${PASS}`, '--out', out, path.join(tmp, 'aligned.apk')]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAPK pronto: ${out}`);
