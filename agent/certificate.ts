// The certificates behind the deck's https address. A phone only trusts https from someone it knows, and nobody hands out
// certificates for a PC at home, so DeskDeck makes its own and you put it on the phone once.
//
// There are three, each signed by the one before it:
//   root     what the phone trusts. The key that belongs to it signs the next one and is then thrown away.
//   signer   its key stays on this PC. It is only good for private network addresses: whoever got hold of it could not
//            pose as your bank, or as any other website.
//   server   for the addresses this PC has right now. Made anew whenever they change, without the phone noticing.
//
// Node can sign but not write certificates, so the few lines of DER (the format they are written in) are here.

import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";

/** What stays in config/tls.json. */
export interface Authority {
  root: string;
  signer: string;
  signerKey: string;
}

const DAY_MS = 24 * 3600_000;
const AUTHORITY_DAYS = 10 * 365;
const SERVER_DAYS = 30;

// ---- DER ----

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const size = Buffer.from(body.length < 0x100 ? [body.length] : [body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag, 0x80 | size.length]), size, body]);
}
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
const octets = (...parts: Buffer[]) => tlv(0x04, ...parts);
const bits = (body: Buffer, unused = 0) => tlv(0x03, Buffer.from([unused]), body);
const YES = tlv(0x01, Buffer.from([0xff]));

function oid(dotted: string): Buffer {
  const [a = 0, b = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = rest.flatMap((n) => {
    const out = [n & 0x7f];
    while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
    return out;
  });
  return tlv(0x06, Buffer.from([a * 40 + b, ...bytes]));
}

function time(ms: number): Buffer {
  const digits = new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  // Up to 2049 the year has two digits; that is how the format wants it.
  return digits < "2050" ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${digits}Z`));
}

const nameOf = (common: string) =>
  seq(...([["2.5.4.10", "DeskDeck"], ["2.5.4.3", common]] as const).map(([type, value]) => tlv(0x31, seq(oid(type), tlv(0x0c, Buffer.from(value))))));

const extension = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [YES] : []), octets(value));

// ---- certificates ----

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const SERVER_AUTH = extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1")));

/** The networks at home: nothing on the internet has one of these addresses. The last is what VPNs like Tailscale use. */
const PRIVATE: readonly [address: string, mask: string][] = [
  ["10.0.0.0", "255.0.0.0"],
  ["172.16.0.0", "255.240.0.0"],
  ["192.168.0.0", "255.255.0.0"],
  ["100.64.0.0", "255.192.0.0"],
];
const ipBytes = (ip: string) => Buffer.from(ip.split(".").map(Number));

export function isPrivate(ip: string): boolean {
  const bytes = ipBytes(ip);
  return PRIVATE.some(([address, mask]) => ipBytes(mask).every((m, i) => ((bytes[i] ?? 0) & m) === ipBytes(address)[i]));
}

/** A limit on addresses alone would leave every name open, so one is allowed that doesn't exist on the internet. */
const ONLY_NAME = "deskdeck.internal";
const ONLY_AT_HOME = extension(
  "2.5.29.30",
  true,
  seq(tlv(0xa0, ...PRIVATE.map(([address, mask]) => seq(tlv(0x87, ipBytes(address), ipBytes(mask)))), seq(tlv(0x82, Buffer.from(ONLY_NAME))))),
);

interface Party {
  name: string;
  key: KeyObject;
}

interface Wanted {
  name: string;
  /** Its public key. */
  key: KeyObject;
  by: Party;
  from: number;
  days: number;
  extensions: Buffer[];
}

const spki = (key: KeyObject) => key.export({ type: "spki", format: "der" });
const keyId = (key: KeyObject) => createHash("sha256").update(spki(key)).digest().subarray(0, 20);

function certificate({ name, key, by, from, days, extensions }: Wanted, byKey: KeyObject): string {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x3f) | 0x40; // a positive number, always as long
  const body = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // version 3
    tlv(0x02, serial),
    ECDSA_SHA256,
    nameOf(by.name),
    // A day early: the phone's clock may be behind.
    seq(time(from - DAY_MS), time(from + days * DAY_MS)),
    nameOf(name),
    spki(key),
    tlv(0xa3, seq(...extensions, extension("2.5.29.14", false, octets(keyId(key))), extension("2.5.29.35", false, seq(tlv(0x80, keyId(byKey)))))),
  );
  const der = seq(body, ECDSA_SHA256, bits(sign("sha256", body, by.key)));
  return `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/.{1,64}/g, "$&\n")}-----END CERTIFICATE-----\n`;
}

const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }) as string;

/** May sign others, and how many of them can follow. */
const signsOthers = (further: number) => [
  extension("2.5.29.19", true, seq(YES, tlv(0x02, Buffer.from([further])))),
  extension("2.5.29.15", true, bits(Buffer.from([0x04]), 2)),
];

/** `pc`: what you find it by in the phone's settings. */
export function newAuthority(pc: string, now = Date.now()): Authority {
  const rootName = `DeskDeck on ${pc.slice(0, 40)}`;
  const root = newKey();
  const signer = newKey();
  const by = { name: rootName, key: root.privateKey };
  return {
    root: certificate({ name: rootName, key: root.publicKey, by, from: now, days: AUTHORITY_DAYS, extensions: signsOthers(1) }, root.publicKey),
    signer: certificate(
      { name: "DeskDeck at home", key: signer.publicKey, by, from: now, days: AUTHORITY_DAYS, extensions: [...signsOthers(0), SERVER_AUTH, ONLY_AT_HOME] },
      root.publicKey,
    ),
    signerKey: pem(signer.privateKey),
  };
}

/** What the server shows for these addresses. Good for a month; make a new one well before that. */
export function serverCertificate(authority: Authority, addresses: readonly string[], now = Date.now()): { key: string; cert: string } {
  const { publicKey, privateKey } = newKey();
  const signer = new X509Certificate(authority.signer);
  const cert = certificate(
    {
      name: "DeskDeck",
      key: publicKey,
      by: { name: "DeskDeck at home", key: createPrivateKey(authority.signerKey) },
      from: now,
      days: SERVER_DAYS,
      extensions: [
        extension("2.5.29.19", true, seq()),
        extension("2.5.29.15", true, bits(Buffer.from([0x80]), 7)),
        SERVER_AUTH,
        extension("2.5.29.17", false, seq(...addresses.map((ip) => tlv(0x87, ipBytes(ip))))),
      ],
    },
    signer.publicKey,
  );
  return { key: pem(privateKey), cert: cert + authority.signer };
}

/** Reads what newAuthority made, or null when it isn't that or its time is up. */
export function readAuthority(raw: unknown, now = Date.now()): Authority | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { root, signer, signerKey } = raw as Record<string, unknown>;
  if (typeof root !== "string" || typeof signer !== "string" || typeof signerKey !== "string") return null;
  try {
    const top = new X509Certificate(root);
    const middle = new X509Certificate(signer);
    const fits = middle.verify(top.publicKey) && middle.checkPrivateKey(createPrivateKey(signerKey));
    return fits && now < Date.parse(middle.validTo) - SERVER_DAYS * DAY_MS ? { root, signer, signerKey } : null;
  } catch {
    return null;
  }
}

/** The root as a file for the phone. */
export const rootFile = (authority: Authority): Buffer => new X509Certificate(authority.root).raw;

/** How the phone's settings show the root, "AB:CD:…", to compare the two. */
export const rootFingerprint = (authority: Authority): string => new X509Certificate(authority.root).fingerprint256;
