/**
 * Signed self-updates, shared by Maestro (server/update/core.ts) and termBot (src/update/core.ts).
 * KEEP THE TWO COPIES IDENTICAL: the release scripts of both repos produce the same manifest format.
 *
 * A release on the feed carries, next to its artifacts:
 *   manifest.json      { schema: 1, product, version, tag, commit, createdAt, assets: [{ name, size, sha256, sha512 }] }
 *   manifest.json.sig  { alg: 'ed25519', keyId, sig }   (detached Ed25519 signature over the exact manifest bytes)
 * The updater trusts a release only when the signature verifies against a built-in public key, the manifest
 * names this product and the release's own version, and every artifact it downloads matches the manifest's
 * size and SHA-256. Channels: `latest` is the newest release (prereleases included); `stable` is the newest
 * release that is not marked prerelease, so a maintainer promotes a build by clearing its prerelease flag.
 *
 * Feeds: the GitHub Releases API (token or the `gh` CLI for private repos) or a plain HTTPS folder
 * (`<base>/releases.json` + `<base>/<tag>/<asset>`), e.g. a public mirror.
 */
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type Channel = 'stable' | 'latest';
export const CHANNELS: readonly Channel[] = ['stable', 'latest'];
export const isChannel = (c: unknown): c is Channel => c === 'stable' || c === 'latest';

export interface ManifestAsset { name: string; size: number; sha256: string; sha512?: string }
export interface Manifest { schema: 1; product: string; version: string; tag: string; commit?: string; createdAt: string; assets: ManifestAsset[] }
export interface SignatureFile { alg: 'ed25519'; keyId: string; sig: string }
/** A trusted release key: `publicKey` is the base64 SPKI DER of an Ed25519 key; `id` is keyIdOf(publicKey). */
export interface TrustedKey { id: string; publicKey: string; comment?: string }

export class UpdateError extends Error {
  constructor(message: string, readonly code: 'feed' | 'auth' | 'signature' | 'checksum' | 'manifest' | 'none' | 'io' | 'unsupported' = 'feed') { super(message); }
}

// ---------- versions ----------
export interface SemVer { major: number; minor: number; patch: number; pre: (string | number)[] }
export function parseVersion(v: string): SemVer | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? +p : p)) : [] };
}
/** Semver precedence: -1, 0 or 1. Unparseable versions sort lowest. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p < q ? -1 : 1;
    if (typeof p === 'number') return -1;
    if (typeof q === 'number') return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// ---------- signatures ----------
export const keyIdOf = (publicKeyB64: string) => createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest('hex').slice(0, 16);

/** Verifies a detached signature over `manifestBytes` and parses the manifest. Throws UpdateError('signature'|'manifest'). */
export function verifyManifest(manifestBytes: Buffer, sigText: string, keys: readonly TrustedKey[], expect: { product: string; version?: string }): Manifest {
  if (!keys.length) throw new UpdateError('No release signing key is built into this copy, so updates cannot be verified. Install the next release by hand.', 'signature');
  let sig: SignatureFile;
  try { sig = JSON.parse(sigText); } catch { throw new UpdateError('The release signature file is not valid JSON.', 'signature'); }
  if (sig?.alg !== 'ed25519' || typeof sig.sig !== 'string' || typeof sig.keyId !== 'string') throw new UpdateError('The release signature has an unknown format.', 'signature');
  const key = keys.find((k) => k.id === sig.keyId);
  if (!key) throw new UpdateError(`The release is signed with an unknown key (${sig.keyId}).`, 'signature');
  let ok = false;
  try { ok = edVerify(null, manifestBytes, createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig.sig, 'base64')); } catch { ok = false; }
  if (!ok) throw new UpdateError('The release signature does not match its manifest.', 'signature');
  let m: Manifest;
  try { m = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new UpdateError('The signed manifest is not valid JSON.', 'manifest'); }
  if (m?.schema !== 1 || !Array.isArray(m.assets) || typeof m.version !== 'string') throw new UpdateError('The signed manifest has an unknown format.', 'manifest');
  if (m.product !== expect.product) throw new UpdateError(`The signed manifest is for ${m.product}, not ${expect.product}.`, 'manifest');
  if (expect.version && compareVersions(m.version, expect.version) !== 0) throw new UpdateError(`The signed manifest is for version ${m.version}, but the release says ${expect.version}.`, 'manifest');
  for (const a of m.assets) if (typeof a?.name !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256) || !Number.isInteger(a.size)) throw new UpdateError('The signed manifest lists a malformed asset.', 'manifest');
  return m;
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}
/** Throws UpdateError('checksum') unless `file` has the manifest's size and SHA-256 for `name`. */
export async function verifyAsset(m: Manifest, name: string, file: string): Promise<ManifestAsset> {
  const a = m.assets.find((x) => x.name === name);
  if (!a) throw new UpdateError(`${name} is not in the signed manifest.`, 'checksum');
  const size = fs.statSync(file).size;
  if (size !== a.size) throw new UpdateError(`${name}: size ${size} does not match the signed manifest (${a.size}).`, 'checksum');
  const got = await sha256File(file);
  if (got !== a.sha256) throw new UpdateError(`${name}: SHA-256 does not match the signed manifest.`, 'checksum');
  return a;
}

// ---------- feeds ----------
export interface FeedAsset { name: string; size: number; url: string }
export interface Release { tag: string; version: string; prerelease: boolean; publishedAt?: string; htmlUrl?: string; assets: FeedAsset[] }
export interface Feed {
  readonly describe: string;
  list(): Promise<Release[]>;
  /** Downloads an asset to `dest` (written via a temp file, then renamed). `maxBytes` guards against a runaway download. */
  download(release: Release, name: string, dest: string, opts?: { maxBytes?: number; onProgress?: (got: number, total: number) => void }): Promise<void>;
}
export type FetchLike = typeof fetch;
const TIMEOUT_MS = 15_000;
const toRelease = (r: any): Release | null => {
  const version = String(r?.tag_name ?? r?.tag ?? '').replace(/^v/, '');
  if (!parseVersion(version) || r?.draft) return null;
  return {
    tag: String(r.tag_name ?? r.tag), version, prerelease: !!r.prerelease, publishedAt: r.published_at ?? r.publishedAt, htmlUrl: r.html_url ?? r.htmlUrl,
    assets: (r.assets ?? []).map((a: any) => ({ name: String(a.name), size: Number(a.size ?? 0), url: String(a.url ?? a.browser_download_url ?? '') })),
  };
};

async function streamToFile(res: Response, dest: string, maxBytes: number, onProgress?: (got: number, total: number) => void) {
  if (!res.body) throw new UpdateError('Empty download.', 'feed');
  const total = Number(res.headers.get('content-length') ?? 0);
  if (total > maxBytes) throw new UpdateError(`Download is larger than allowed (${total} bytes).`, 'feed');
  const tmp = `${dest}.part-${process.pid}`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let got = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      got += chunk.length;
      if (got > maxBytes) return cb(new UpdateError('Download exceeded the allowed size.', 'feed'));
      onProgress?.(got, total);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as any), meter, fs.createWriteStream(tmp, { mode: 0o644 }));
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e instanceof UpdateError ? e : new UpdateError(`Download failed: ${(e as Error).message}`, 'feed');
  }
}

/** Runs `gh` (GitHub CLI) with its own stored login; we never see the token. */
export function ghAvailable(): Promise<boolean> {
  return new Promise((resolve) => execFile('gh', ['auth', 'status', '--hostname', 'github.com'], { timeout: 5000, windowsHide: true }, (e) => resolve(!e)));
}
function ghJson(args: string[]): Promise<any> {
  return new Promise((resolve, reject) => execFile('gh', args, { timeout: TIMEOUT_MS, maxBuffer: 16 << 20, windowsHide: true }, (e, out) => {
    if (e) return reject(new UpdateError(`gh ${args[0]} failed: ${String((e as any).stderr ?? e.message).trim().split('\n')[0]}`, 'auth'));
    try { resolve(JSON.parse(out)); } catch { reject(new UpdateError('gh returned something that is not JSON.', 'feed')); }
  }));
}

export interface GitHubFeedOpts { repo: string; apiBase?: string; token?: string; useGh?: boolean | 'auto'; fetchImpl?: FetchLike; userAgent?: string }
/** GitHub Releases. Public repos need nothing; private ones need a token or a signed-in `gh`. */
export class GitHubFeed implements Feed {
  private readonly api: string;
  private readonly f: FetchLike;
  private viaGh: boolean | null = null;
  constructor(private o: GitHubFeedOpts) { this.api = (o.apiBase ?? 'https://api.github.com').replace(/\/+$/, ''); this.f = o.fetchImpl ?? fetch; }
  get describe() { return `GitHub releases of ${this.o.repo}${this.viaGh ? ' (via gh)' : this.o.token ? ' (with a token)' : ''}`; }
  private headers(accept: string): Record<string, string> {
    const h: Record<string, string> = { accept, 'user-agent': this.o.userAgent ?? 'maastor-updater', 'x-github-api-version': '2022-11-28' };
    if (this.o.token) h.authorization = `Bearer ${this.o.token}`;
    return h;
  }
  private async useGh(): Promise<boolean> {
    if (this.o.useGh === false || this.o.token) return false;
    if (this.viaGh === null) this.viaGh = this.o.useGh === true || await ghAvailable();
    return this.viaGh;
  }
  private validateApiUrl(): URL {
    let apiUrl: URL;
    try { apiUrl = new URL(this.api); } catch { throw new UpdateError(`Invalid GitHub API URL (${this.api}).`, 'feed'); }
    const isLocal = apiUrl.protocol === 'http:' && (apiUrl.hostname === '127.0.0.1' || apiUrl.hostname === 'localhost');
    if (apiUrl.protocol !== 'https:' && !isLocal) {
      throw new UpdateError(`Refusing to send GitHub credentials over non-HTTPS API URL (${this.api}).`, 'feed');
    }
    return apiUrl;
  }
  async list(): Promise<Release[]> {
    this.validateApiUrl();
    let res: Response | null = null;
    try { res = await this.f(`${this.api}/repos/${this.o.repo}/releases?per_page=40`, { headers: this.headers('application/vnd.github+json'), signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch (e) { if (!(await this.useGh())) throw new UpdateError(`Couldn't reach ${this.api}: ${(e as Error).message}`, 'feed'); }
    if (res?.ok) return ((await res.json()) as any[]).map(toRelease).filter((r): r is Release => !!r);
    if (res && res.status !== 404 && res.status !== 401 && res.status !== 403) throw new UpdateError(`GitHub answered ${res.status} for the release list.`, 'feed');
    if (await this.useGh()) return ((await ghJson(['api', `repos/${this.o.repo}/releases?per_page=40`])) as any[]).map(toRelease).filter((r): r is Release => !!r);
    if (res?.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      throw new UpdateError(`GitHub API rate limit exceeded for ${this.o.repo}. Try again later, sign in with \`gh auth login\`, or set a GitHub token.`, 'feed');
    }
    throw new UpdateError(`Can't read the releases of ${this.o.repo} (${res?.status ?? 'no answer'}). If it is private, sign in with \`gh auth login\` or set a token with read access.`, 'auth');
  }
  async download(release: Release, name: string, dest: string, opts: { maxBytes?: number; onProgress?: (got: number, total: number) => void } = {}) {
    const a = release.assets.find((x) => x.name === name);
    if (!a) throw new UpdateError(`Release ${release.tag} has no ${name}.`, 'none');
    const maxBytes = opts.maxBytes ?? 1 << 30;
    if (this.viaGh) {
      const id = /\/assets\/(\d+)$/.exec(a.url)?.[1];
      if (!id) throw new UpdateError(`Can't download ${name} with gh.`, 'feed');
      const tmp = `${dest}.part-${process.pid}`;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      await new Promise<void>((resolve, reject) => {
        const out = fs.openSync(tmp, 'w');
        const p = spawn('gh', ['api', '-H', 'Accept: application/octet-stream', `repos/${this.o.repo}/releases/assets/${id}`], { stdio: ['ignore', out, 'pipe'], windowsHide: true });
        let err = '';
        p.stderr!.on('data', (d) => { err += d; });
        p.on('error', (e) => { fs.closeSync(out); reject(e); });
        p.on('close', (code) => { fs.closeSync(out); code === 0 ? resolve() : reject(new UpdateError(`gh couldn't download ${name}: ${err.trim().split('\n')[0]}`, 'feed')); });
      }).catch((e) => { fs.rmSync(tmp, { force: true }); throw e; });
      if (fs.statSync(tmp).size > maxBytes) { fs.rmSync(tmp, { force: true }); throw new UpdateError('Download exceeded the allowed size.', 'feed'); }
      fs.renameSync(tmp, dest);
      return;
    }
    const apiUrl = this.validateApiUrl();
    let assetUrl: URL;
    try {
      assetUrl = new URL(a.url);
    } catch {
      throw new UpdateError(`Invalid asset URL for ${name}.`, 'feed');
    }
    const isLocalApi = apiUrl.protocol === 'http:' && (apiUrl.hostname === '127.0.0.1' || apiUrl.hostname === 'localhost');
    if (
      (assetUrl.protocol !== 'https:' && !(isLocalApi && assetUrl.protocol === 'http:'))
      || assetUrl.origin !== apiUrl.origin
    ) {
      throw new UpdateError(`Refusing to send GitHub credentials to unexpected origin (${assetUrl.origin}).`, 'feed');
    }
    // Use manual redirect on the authenticated API call, then follow Location WITHOUT Authorization.
    const timeout = AbortSignal.timeout(10 * 60_000);
    let res = await this.f(assetUrl.toString(), {
      headers: this.headers('application/octet-stream'),
      redirect: 'manual',
      signal: timeout,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new UpdateError(`Downloading ${name} redirected (${res.status}) without Location.`, 'feed');
      let nextUrl: URL;
      try { nextUrl = new URL(loc, assetUrl); } catch { throw new UpdateError(`Downloading ${name} redirected to an invalid URL.`, 'feed'); }
      const nextIsLocal = isLocalApi && nextUrl.protocol === 'http:' && (nextUrl.hostname === '127.0.0.1' || nextUrl.hostname === 'localhost');
      if (nextUrl.protocol !== 'https:' && !nextIsLocal) {
        throw new UpdateError(`Refusing non-HTTPS redirect for ${name} (${nextUrl.protocol}).`, 'feed');
      }
      res = await this.f(nextUrl.toString(), {
        headers: { accept: 'application/octet-stream', 'user-agent': this.o.userAgent ?? 'maastor-updater' },
        redirect: 'follow',
        signal: timeout,
      });
    }
    if (!res.ok) throw new UpdateError(`Downloading ${name} failed (${res.status}).`, res.status === 404 || res.status === 401 ? 'auth' : 'feed');
    await streamToFile(res, dest, maxBytes, opts.onProgress);
  }
}

/** A plain HTTPS folder: `<base>/releases.json` = [{ tag, prerelease, publishedAt }], assets at `<base>/<tag>/<name>`. */
export class StaticFeed implements Feed {
  private readonly f: FetchLike;
  constructor(private base: string, fetchImpl?: FetchLike) { this.base = base.replace(/\/+$/, ''); this.f = fetchImpl ?? fetch; }
  get describe() { return this.base; }
  async list(): Promise<Release[]> {
    let res: Response;
    try { res = await this.f(`${this.base}/releases.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch (e) { throw new UpdateError(`Couldn't reach ${this.base}: ${(e as Error).message}`, 'feed'); }
    if (!res.ok) throw new UpdateError(`${this.base}/releases.json answered ${res.status}.`, 'feed');
    const list = (await res.json()) as any[];
    return list.map((r) => toRelease({ ...r, assets: (r.assets ?? []).map((a: any) => (typeof a === 'string' ? { name: a } : a)).map((a: any) => ({ ...a, url: `${this.base}/${encodeURIComponent(r.tag)}/${encodeURIComponent(a.name)}` })) }))
      .filter((r): r is Release => !!r);
  }
  async download(release: Release, name: string, dest: string, opts: { maxBytes?: number; onProgress?: (got: number, total: number) => void } = {}) {
    const url = release.assets.find((a) => a.name === name)?.url ?? `${this.base}/${encodeURIComponent(release.tag)}/${encodeURIComponent(name)}`;
    const res = await this.f(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new UpdateError(`Downloading ${name} failed (${res.status}).`, res.status === 404 ? 'none' : 'feed');
    await streamToFile(res, dest, opts.maxBytes ?? 1 << 30, opts.onProgress);
  }
}

/** The newest release on a channel (stable skips prereleases). */
export function pickRelease(releases: readonly Release[], channel: Channel): Release | null {
  let best: Release | null = null;
  for (const r of releases) {
    if (channel === 'stable' && (r.prerelease || parseVersion(r.version)!.pre.length)) continue;
    if (!best || compareVersions(r.version, best.version) > 0) best = r;
  }
  return best;
}

export interface Verified { release: Release; manifest: Manifest; dir: string }
/** Downloads and verifies the release's manifest into `dir` (manifest.json + manifest.json.sig). */
export async function fetchVerifiedManifest(feed: Feed, release: Release, dir: string, keys: readonly TrustedKey[], product: string): Promise<Verified> {
  fs.mkdirSync(dir, { recursive: true });
  const mf = path.join(dir, 'manifest.json'), sf = path.join(dir, 'manifest.json.sig');
  if (!release.assets.some((a) => a.name === 'manifest.json') || !release.assets.some((a) => a.name === 'manifest.json.sig')) throw new UpdateError(`Release ${release.tag} has no signed manifest.`, 'signature');
  await feed.download(release, 'manifest.json', mf, { maxBytes: 1 << 20 });
  await feed.download(release, 'manifest.json.sig', sf, { maxBytes: 1 << 16 });
  const manifest = verifyManifest(fs.readFileSync(mf), fs.readFileSync(sf, 'utf8'), keys, { product, version: release.version });
  return { release, manifest, dir };
}

export interface CheckResult { current: string; channel: Channel; latest: string | null; available: boolean; release: Release | null; manifest: Manifest | null; checkedAt: number }
/**
 * Asks the feed for the newest release on `channel`, and when it is newer than `current`, verifies its manifest.
 * Throws UpdateError when the feed can't be read or the newer release isn't signed by a trusted key.
 */
export async function checkForUpdate(o: { feed: Feed; channel: Channel; current: string; product: string; keys: readonly TrustedKey[]; workDir: string; target?: string }): Promise<CheckResult> {
  const rel = pickRelease(await o.feed.list(), o.channel);
  const base = { current: o.current, channel: o.channel, checkedAt: Date.now() };
  if (!rel || compareVersions(rel.version, o.current) <= 0) return { ...base, latest: rel?.version ?? null, available: false, release: rel, manifest: null };
  const v = await fetchVerifiedManifest(o.feed, rel, path.join(o.workDir, rel.tag), o.keys, o.product);
  return { ...base, latest: rel.version, available: true, release: rel, manifest: v.manifest };
}

/** A token from the environment for a private feed. Never logged; only sent to the feed's API host. */
export function tokenFromEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string | undefined {
  for (const n of names) { const v = env[n]?.trim(); if (v) return v; }
  return undefined;
}
