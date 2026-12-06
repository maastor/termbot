import type { TrustedKey } from './core.js';
/**
 * Ed25519 public keys that sign Maestro and termBot releases (scripts/release/keygen.mjs adds entries here).
 * Empty until the maintainer creates the key: until then the app checks for updates but refuses to install
 * one, because it can't be verified. Keep old keys listed during a rotation so older releases still verify.
 */
export const RELEASE_KEYS: TrustedKey[] = [
  {"id":"2f150aaeffd15da8","publicKey":"MCowBQYDK2VwAyEADKByr4qleMgprr2Ca0LTWVZH6nYIM3kMUbyu8Vkk7Ow=","comment":"maastor release key 2026-12-06"},
];
