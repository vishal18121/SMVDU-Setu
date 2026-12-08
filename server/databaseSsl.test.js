import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readDatabaseSslOption } from './databaseSsl.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));

// TEST FIXTURE ONLY: throwaway self-signed certificate for CN/SAN "localhost" and its
// throwaway private key, generated solely for this test. Not a real credential.
const TEST_FIXTURE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDLUnDWO+VxkSF+
aZkIircjmCNyWPPklI6iSJafiXbxLU1hlSuo0mQqyblP27MbQiyKBulFe7xAXVGe
XP7Y9ybD+a0tMA7rU8NDiZmjOj2rUD3Qe9SUH58yQX9Qv0Rnqv1ftMXq72Q8N38o
YjPe5sSkMuNWpeN8lkN2PRbB64ughSGW9hSbils+UmD1vbkuux/BtJd/CFlp26lh
w8nlBgZh8gECSCD0PHmRiDnmeBMKyjUXGfp0rYi8nMU40s9rpcMkk25tzBbOGDlX
sN54eDW5rUZUfIfWAtUZnHnI6YGk9Dpwnft3Yyo3ABmSdO+vJAQJX/Jmq76Ji+/2
PxjLX13bAgMBAAECggEAWNpONVE3k8m4uWWsWu9D2WpDE1WMP/gr3P+b01xffkYt
6tclnUFURN6i/SMlwmPI0wjyKEtKmVYutOYu+OIJLtuNspGt82lHi9w2J/7rtFH8
sX9sBs9K4st8t+zeF+/BinGVjHXRd/9Isn037dErXhZfAx67q1Z/ZMyNhXFKM3sz
JNaznOWWn6DuN6Nx9GPKjY8gTXA6zdqIjhqHOYcsHTQtzS3PTwI7OrSprN+18k5b
5Byh5Z4LyidWK9/614UFv5TALIrlm0u2gkmDj4l01OzL3hCsjRlcoOpDfhYFCtol
m8tsU802I71ReJi1tCWUYb8q9C6sFl16AgkFN/ErAQKBgQDnvAE4maJWEPbg30Kd
ZEWEppiST97nmojhyMIUIAYGR2l4E5H3yZ5PDwy8PMx5B3jMNx2e05QmArMex/oM
s0iOOjas2HjR6WfNm6rLRiE5b/Doi71j0I8agpHGcqJXbAHB5D3xQXMsJo0Snd2X
GEouprEBMaZud5d4FuarNAGuvQKBgQDgnMyYnUiGau4cnVSxvtLcvQ+Yzugnvort
kByxTLy7ap6/REZaZIaeqqvKl5D5rFNI9cqIzW9Tfj8r2MPR9LfnW/eApGLWtw4U
p7cT1LDCz0yFKOKDk47Qqm4zZ8i1zIw1tNb1DRepiGjTjz6MPxSuIiatPoRPKsEf
NNel7mf0dwKBgQCMn8A18rVaeSz3xUQNcv3kw5wunZ1s+pA6Q7PStqQxR0Cvh2C6
93TEESPvTw3eHDSn6IJnEYoDjvvXoA8TifBrrtPjC/I1n+hIE0EP3dznmBCfbb1e
Rv+wXK/Nt17gokBmwvT75HXZwwM02uvPdwP9T1Z2nQScYKJgU7VjC0pCGQKBgQDV
Qgq/nBYQCdaqNHcFjDiIfLkiTND/a1pc1Edpz4IiL8kpsJlbmbZ3T3Rslht/8q3g
x/3Uhbj9fRBdgSHrZn51nEwSSAHP+13THqokmfx5+nictYTbiG5AkJCxHgjjE6LM
Gzc804Fz5aAhvg+U+Q+ZhbNTKdhVkjJqfrGBSipJYQKBgFtfvOmdVNH4zrYUUSBx
XLiC/1JyY+4fIWcfLZYTDBQ4dqejmkrw5Sqyo9khXPZp9lvI/vDaDA9rH+5Fjp4a
pv2rYkbJP6hhXLBHsyoY7ELINBdDwmJjAxYnndD6dBXo9hJUIQoCUlQOZRqdwuui
NLOKQ1tDLJejn4cFdPMpsvTR
-----END PRIVATE KEY-----
`;
const TEST_FIXTURE_CERT = `-----BEGIN CERTIFICATE-----
MIIDITCCAgmgAwIBAgIULi3LqNd73zK1AaivlSM05ajgk7owDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIwODE0MTU1MloYDzIxMjYx
MTE0MTQxNTUyWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDLUnDWO+VxkSF+aZkIircjmCNyWPPklI6iSJafiXbx
LU1hlSuo0mQqyblP27MbQiyKBulFe7xAXVGeXP7Y9ybD+a0tMA7rU8NDiZmjOj2r
UD3Qe9SUH58yQX9Qv0Rnqv1ftMXq72Q8N38oYjPe5sSkMuNWpeN8lkN2PRbB64ug
hSGW9hSbils+UmD1vbkuux/BtJd/CFlp26lhw8nlBgZh8gECSCD0PHmRiDnmeBMK
yjUXGfp0rYi8nMU40s9rpcMkk25tzBbOGDlXsN54eDW5rUZUfIfWAtUZnHnI6YGk
9Dpwnft3Yyo3ABmSdO+vJAQJX/Jmq76Ji+/2PxjLX13bAgMBAAGjaTBnMB0GA1Ud
DgQWBBRZdgQQzVz3Z9AjrDKNpGk7Wgy0MDAfBgNVHSMEGDAWgBRZdgQQzVz3Z9Aj
rDKNpGk7Wgy0MDAPBgNVHRMBAf8EBTADAQH/MBQGA1UdEQQNMAuCCWxvY2FsaG9z
dDANBgkqhkiG9w0BAQsFAAOCAQEAg0qTHUaccWtLz8zVhfPNaitkvSOcAu0LuU9d
ycdiDXXzUqT80h1jKrIxBJBWiIgbVNfud7+LOkunUFCuS51agl+b9Li8goLfV22o
qjOsAkw2evylX0aYsQvfTD15+qhvENj552O1rsrtZmDchIFzteNbR3JiQ6ZQVWyU
rz9ipGDc00J7XX+MJPhXft7fFKP74nSbDQsjCdXULhni8rhKxRZP9fXoYEFTqkw0
pQAu0L9oABDPTCheQQ7pxRBGQ7xhVDNVAhfjlTsy+FKrcpO56DCr36nY/hQroGOk
P+1XIx3GoTGaj7DfEyCri7s/7lQXH01vMb1K6Al/mAX2+XluEg==
-----END CERTIFICATE-----
`;

test('DB_SSL unset, empty or false returns undefined', () => {
  for (const env of [{}, { DB_SSL: '' }, { DB_SSL: '   ' }, { DB_SSL: 'false' }, { DB_SSL: 'FALSE' }, { DB_SSL: ' false ' }])
    assert.equal(readDatabaseSslOption(env), undefined, JSON.stringify(env));
});

test('DB_SSL true (any case, trimmed) returns verified TLS option', () => {
  for (const value of ['true', 'TRUE', ' true ']) {
    const option = readDatabaseSslOption({ DB_SSL: value });
    assert.deepEqual(option, { rejectUnauthorized: true });
    assert.notEqual(option.rejectUnauthorized, false);
  }
});

test('each call returns a fresh object', () => {
  const a = readDatabaseSslOption({ DB_SSL: 'true' });
  const b = readDatabaseSslOption({ DB_SSL: 'true' });
  assert.notEqual(a, b);
  a.rejectUnauthorized = false;
  assert.equal(readDatabaseSslOption({ DB_SSL: 'true' }).rejectUnauthorized, true);
});

test('invalid DB_SSL values throw', () => {
  for (const value of ['yes', '1', 'require', '0', 'no-verify'])
    assert.throws(() => readDatabaseSslOption({ DB_SSL: value }), { message: 'DB_SSL must be "true" or "false".' }, value);
});

test('server/index.js spreads the option into the pool', () => {
  const source = fs.readFileSync(path.join(serverDir, 'index.js'), 'utf8');
  assert.match(source, /import \{ readDatabaseSslOption \} from '\.\/databaseSsl\.js';/);
  assert.match(source, /const databaseSsl = readDatabaseSslOption\(\);/);
  assert.match(source, /\.\.\.\(databaseSsl \? \{ ssl: databaseSsl \} : \{\}\)/);
});

test('no server source disables certificate verification', () => {
  const pattern = new RegExp('rejectUnauthorized' + '\\s*:\\s*false');
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|cjs|ts)$/.test(entry.name) && full !== fileURLToPath(import.meta.url)
        && pattern.test(fs.readFileSync(full, 'utf8'))) found.push(path.relative(serverDir, full));
    }
  };
  walk(serverDir);
  assert.deepEqual(found, []);
});

test('pg rejects a self-signed server certificate when DB_SSL=true', async () => {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', first => {
      // PostgreSQL SSLRequest: 8 bytes, length 8 + code 80877103.
      if (first.length !== 8 || first.readInt32BE(4) !== 80877103) { socket.destroy(); return; }
      socket.write('S');
      const secure = new tls.TLSSocket(socket, { isServer: true, key: TEST_FIXTURE_KEY, cert: TEST_FIXTURE_CERT });
      secure.on('error', () => {});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const client = new pg.Client({
    host: 'localhost', port, database: 'x', user: 'x', password: 'x',
    connectionTimeoutMillis: 5000,
    ssl: readDatabaseSslOption({ DB_SSL: 'true' }),
  });
  client.on('error', () => {});
  try {
    await assert.rejects(client.connect(), error =>
      /SELF_SIGNED|self.signed|certificate/i.test(`${error.code} ${error.message}`));
  } finally {
    client.end().catch(() => {});
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});