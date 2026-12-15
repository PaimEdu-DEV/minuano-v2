/**
 * Certificado HTTPS para DESENVOLVIMENTO LOCAL (mesmo princípio do mkcert).
 *
 *   node scripts/dev-cert.mjs        (executado automaticamente por `npm run dev`)
 *
 * WebXR só funciona em CONTEXTO SEGURO: https:// ou http://localhost. O óculos acessa o PC pelo IP
 * da rede (http://192.168.x.x:5173 NÃO é contexto seguro → navigator.xr indisponível). Por isso o
 * servidor de desenvolvimento roda em HTTPS com:
 *
 *   certs/teknike-dev-ca.crt  / .cer   — autoridade certificadora LOCAL (10 anos). Pode ser instalada como
 *                                         confiável no PC/óculos para eliminar o aviso do navegador.
 *   certs/dev-server.crt / .key        — certificado do servidor assinado pela CA local, com SAN para
 *                                         localhost, 127.0.0.1, ::1 e TODOS os IPv4 atuais da máquina.
 *
 * A CA é criada uma única vez; o certificado do servidor é refeito quando um IP novo aparece
 * (ex.: troca de rede Wi-Fi) ou quando estiver perto de vencer. Nada é instalado no sistema.
 * A pasta certs/ está no .gitignore (a chave privada da CA nunca deve ser versionada).
 */
import forge from 'node-forge';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve('certs');
const CA_KEY = path.join(DIR, 'teknike-dev-ca.key');
const CA_CRT = path.join(DIR, 'teknike-dev-ca.crt');
const CA_CER = path.join(DIR, 'teknike-dev-ca.cer');
const SRV_KEY = path.join(DIR, 'dev-server.key');
const SRV_CRT = path.join(DIR, 'dev-server.crt');
const { pki, md } = forge;

export function localIPv4() {
  const out = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.add(a.address);
  }
  return [...out];
}

function serial() {
  return '01' + forge.util.bytesToHex(forge.random.getBytesSync(15));
}

function createCA() {
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 86400000);
  const attrs = [{ name: 'commonName', value: 'Teknike VR Dev Local CA' }, { name: 'organizationName', value: 'Teknike (desenvolvimento local)' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, md.sha256.create());
  fs.writeFileSync(CA_KEY, pki.privateKeyToPem(keys.privateKey), { mode: 0o600 });
  fs.writeFileSync(CA_CRT, pki.certificateToPem(cert));
  fs.writeFileSync(CA_CER, Buffer.from(forge.asn1.toDer(pki.certificateToAsn1(cert)).getBytes(), 'binary'));
  return { cert, key: keys.privateKey };
}

function loadCA() {
  if (!fs.existsSync(CA_KEY) || !fs.existsSync(CA_CRT)) return createCA();
  return { cert: pki.certificateFromPem(fs.readFileSync(CA_CRT, 'utf8')), key: pki.privateKeyFromPem(fs.readFileSync(CA_KEY, 'utf8')) };
}

function serverNeedsRenewal(ips) {
  if (!fs.existsSync(SRV_CRT) || !fs.existsSync(SRV_KEY)) return 'certificado ausente';
  const cert = pki.certificateFromPem(fs.readFileSync(SRV_CRT, 'utf8'));
  if (cert.validity.notAfter.getTime() - Date.now() < 15 * 86400000) return 'vencendo';
  const san = cert.getExtension('subjectAltName')?.altNames ?? [];
  const have = new Set(san.filter((a) => a.type === 7).map((a) => a.ip));
  const missing = ips.filter((ip) => !have.has(ip));
  return missing.length ? `IP novo: ${missing.join(', ')}` : null;
}

function createServer(ca, ips) {
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
  cert.setSubject([{ name: 'commonName', value: 'teknike-vr-dev' }]);
  cert.setIssuer(ca.cert.subject.attributes);
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 2, value: os.hostname().toLowerCase() },
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '::1' },
    ...ips.map((ip) => ({ type: 7, ip })),
  ];
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
    // usa o identificador GRAVADO na CA (recalculá-lo pode divergir e quebrar a cadeia)
    { name: 'authorityKeyIdentifier', keyIdentifier: forge.util.hexToBytes(ca.cert.getExtension('subjectKeyIdentifier').subjectKeyIdentifier) },
  ]);
  cert.sign(ca.key, md.sha256.create());
  fs.writeFileSync(SRV_KEY, pki.privateKeyToPem(keys.privateKey), { mode: 0o600 });
  // cadeia completa (servidor + CA) para clientes que não conhecem a CA intermediária
  fs.writeFileSync(SRV_CRT, pki.certificateToPem(cert) + pki.certificateToPem(ca.cert));
}

/** Garante os certificados e retorna os caminhos (usado também pelo vite.config.js). */
export function ensureDevCert({ quiet = false } = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const ips = localIPv4();
  const ca = loadCA();
  const reason = serverNeedsRenewal(ips);
  if (reason) {
    createServer(ca, ips);
    if (!quiet) console.log(`[dev-cert] certificado do servidor gerado (${reason}) para: localhost, 127.0.0.1, ${ips.join(', ')}`);
  } else if (!quiet) {
    console.log(`[dev-cert] certificado válido para: localhost, 127.0.0.1, ${ips.join(', ')}`);
  }
  return { key: SRV_KEY, cert: SRV_CRT, ca: CA_CRT, caDer: CA_CER, ips };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('dev-cert.mjs')) {
  const r = ensureDevCert();
  console.log(`[dev-cert] CA local: ${path.relative(process.cwd(), r.ca)}  (opcional: instale como confiável para remover o aviso)`);
}
