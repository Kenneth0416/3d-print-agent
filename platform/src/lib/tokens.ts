import { SignJWT, jwtVerify, exportJWK, generateKeyPair, importJWK, type JWK, type CryptoKey } from 'jose';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.js';

export interface AccessClaims {
  sub: string;
  handle: string;
  role: 'user' | 'moderator' | 'admin';
  sid: string;
}

export interface TokenService {
  sign(claims: AccessClaims): Promise<string>;
  verify(token: string): Promise<AccessClaims>;
  jwks(): { keys: JWK[] };
  ttlSec: number;
}

export async function createTokenService(cfg: Config): Promise<TokenService> {
  let privateKey: CryptoKey;
  let publicJwk: JWK;
  let kid: string;
  if (cfg.JWT_PRIVATE_JWK) {
    const jwk = JSON.parse(cfg.JWT_PRIVATE_JWK) as JWK;
    kid = jwk.kid ?? 'default';
    privateKey = (await importJWK(jwk, 'ES256')) as CryptoKey;
    const { d: _d, ...pub } = jwk;
    publicJwk = pub;
  } else {
    if (cfg.NODE_ENV === 'production') throw new Error('JWT_PRIVATE_JWK is required in production');
    const pair = await generateKeyPair('ES256', { extractable: true });
    privateKey = pair.privateKey;
    publicJwk = await exportJWK(pair.publicKey);
    kid = `dev-${randomUUID()}`;
  }
  publicJwk = { ...publicJwk, kid, alg: 'ES256', use: 'sig' };
  const publicKey = (await importJWK(publicJwk, 'ES256')) as CryptoKey;

  return {
    ttlSec: cfg.ACCESS_TOKEN_TTL_SEC,
    async sign(c) {
      return new SignJWT({ handle: c.handle, role: c.role, sid: c.sid })
        .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
        .setSubject(c.sub)
        .setIssuer(cfg.JWT_ISSUER)
        .setAudience(cfg.JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(`${cfg.ACCESS_TOKEN_TTL_SEC}s`)
        .sign(privateKey);
    },
    async verify(token) {
      const { payload } = await jwtVerify(token, publicKey, {
        issuer: cfg.JWT_ISSUER,
        audience: cfg.JWT_AUDIENCE,
        algorithms: ['ES256'],
      });
      return {
        sub: payload.sub!,
        handle: payload.handle as string,
        role: payload.role as AccessClaims['role'],
        sid: payload.sid as string,
      };
    },
    jwks: () => ({ keys: [publicJwk] }),
  };
}
