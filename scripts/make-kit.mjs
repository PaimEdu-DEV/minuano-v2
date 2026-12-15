// Monta o KIT OFFLINE em kit-offline/VibraVR: VibraVR.exe (um arquivo só) + LEIA-ME.
//   npm run kit
// VibraVR.exe = servidor do kit (kit/servidor.cjs) embutido no Node (Single Executable Application), com
// o app (dist) e o adb embutidos — extraídos em %LOCALAPPDATA%\VibraVR ao abrir. Sem internet e sem Wi-Fi:
// o óculos acessa o notebook pelo cabo USB (adb reverse).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'kit-offline', 'VibraVR');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'vibra-kit-'));   // tudo o que vai embutido no .exe
execSync('npm run build', { cwd: root, stdio: 'inherit' });
try { fs.rmSync(path.join(out, 'VibraVR.exe'), { force: true }); } catch { /* em uso */ }
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(root, 'dist'), path.join(stage, 'app'), { recursive: true });
fs.copyFileSync(path.join(root, 'kit', 'LEIA-ME.txt'), path.join(out, 'LEIA-ME.txt'));
const pt = path.join(root, 'tools', 'platform-tools');
fs.mkdirSync(path.join(stage, 'adb'));
let adbOk = 0;
for (const f of ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'libwinpthread-1.dll']) if (fs.existsSync(path.join(pt, f))) { fs.copyFileSync(path.join(pt, f), path.join(stage, 'adb', f)); adbOk++; }
if (!adbOk) throw new Error('adb não encontrado em tools/platform-tools (rode npm run vr:usb uma vez com internet para baixar)');

// lista do que vai embutido no .exe
const files = fs.readdirSync(stage, { recursive: true }).filter((f) => fs.statSync(path.join(stage, f)).isFile()).map((f) => f.split(path.sep).join('/'));
const assets = Object.fromEntries(files.map((f) => [f, path.join(stage, f)]));
fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ stamp: String(Date.now()), files }));
assets['manifest.json'] = path.join(stage, 'manifest.json');

// VibraVR.exe: Node + servidor + arquivos num executável só
const blob = path.join(stage, 'sea.blob'), exe = path.join(out, 'VibraVR.exe');
fs.writeFileSync(path.join(stage, 'sea.json'), JSON.stringify({ main: path.join(root, 'kit', 'servidor.cjs'), output: blob, disableExperimentalSEAWarning: true, assets }));
execSync(`"${process.execPath}" --experimental-sea-config "${path.join(stage, 'sea.json')}"`, { stdio: 'inherit' });
fs.copyFileSync(process.execPath, exe);
execSync(`npx --yes postject@1.0.0-alpha.6 "${exe}" NODE_SEA_BLOB "${blob}" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`, { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
console.log(`\nKit pronto: ${out}`);
