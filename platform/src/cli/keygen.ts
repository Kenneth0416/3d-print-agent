// Prints a fresh ES256 private JWK for JWT_PRIVATE_JWK.
import { exportJWK, generateKeyPair } from 'jose';
import { randomUUID } from 'node:crypto';

const { privateKey } = await generateKeyPair('ES256', { extractable: true });
const jwk = await exportJWK(privateKey);
console.log(JSON.stringify({ ...jwk, kid: randomUUID(), alg: 'ES256', use: 'sig' }));
