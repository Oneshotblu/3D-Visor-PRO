// Costruisce l'APK Android (visualizzatore semplificato, in verticale): interfaccia mobile -> progetto Gradle -> release/.
// Serve l'SDK Android; il JDK è quello di Android Studio se JAVA_HOME non è impostata. Firma con la chiave di debug.
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const droid = join(root, 'android');
const run = (cmd, cwd = root, env = {}) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
const fail = (msg) => {
  console.error('\nErrore: ' + msg);
  process.exit(1);
};

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

// ---- SDK e JDK ----
const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk')].find((p) => p && existsSync(p));
if (!sdk) fail("SDK Android non trovato: installa Android Studio o imposta ANDROID_HOME.");
const javaHome = process.env.JAVA_HOME || 'C:\\Program Files\\Android\\Android Studio\\jbr';
if (!existsSync(join(javaHome, 'bin', 'java.exe'))) fail(`JDK non trovato in «${javaHome}»: imposta JAVA_HOME.`);

// ---- 1. interfaccia mobile -> android/app/src/main/assets/www ----
console.log(`\n[1/3] Interfaccia mobile (versione ${version})…`);
run('npx tsc -b');
run('npx vite build -c vite.mobile.config.ts');

// ---- 2. APK con Gradle ----
console.log('\n[2/3] Compilo l’APK con Gradle (la prima volta può volerci qualche minuto)…');
writeFileSync(join(droid, 'local.properties'), `sdk.dir=${sdk.replace(/\\/g, '/')}\n`);
// --no-daemon: a fine lavoro non resta nessun processo Gradle acceso
run('.\\gradlew.bat assembleRelease --no-daemon', droid, { JAVA_HOME: javaHome });

// ---- 3. copia in release/ ----
const apk = join(droid, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(apk)) fail(`APK non trovato: ${apk}`);
mkdirSync(join(root, 'release'), { recursive: true });
const out = join(root, 'release', `3D Visor PRO ${version}.apk`);
copyFileSync(apk, out);
console.log(`\n[3/3] Fatto: ${out}`);
