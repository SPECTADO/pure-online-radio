import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * A passkey for tests: a real ES256 key, real signatures and hand-made CBOR, so @simplewebauthn/server verifies
 * exactly what it would get from a browser. Every check the api relies on can be broken one at a time.
 */

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function cborHead(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  return Buffer.from([(major << 5) | 25, value >> 8, value & 255]);
}

export function cbor(value: Cbor): Buffer {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([cborHead(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([cborHead(2, value.length), value]);
  return Buffer.concat([cborHead(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest();
const b64 = (data: string | Uint8Array) => Buffer.from(data).toString("base64url");

export interface Faults {
  /** false: the authenticator did not check a fingerprint, face or PIN. */
  userVerified?: boolean;
  origin?: string;
  rpId?: string;
  userHandle?: string | null;
  attestation?: { fmt: string; attStmt: Map<string, Cbor> };
}

export class VirtualPasskey {
  readonly id = b64(randomBytes(32));
  counter = 0;
  userHandle = "";
  private readonly key: KeyObject;
  private readonly cosePublicKey: Buffer;

  constructor(private readonly origin: string) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y } = publicKey.export({ format: "jwk" });
    this.key = privateKey;
    this.cosePublicKey = cbor(
      new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")]]),
    );
  }

  private clientData(type: string, challenge: string, faults: Faults): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: faults.origin ?? this.origin, crossOrigin: false }));
  }

  private authData(faults: Faults, credential?: Buffer): Buffer {
    const flags = 1 | (faults.userVerified === false ? 0 : 4) | (credential ? 64 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const rpId = faults.rpId ?? new URL(this.origin).hostname;
    return Buffer.concat([sha(rpId), Buffer.from([flags]), counter, credential ?? Buffer.alloc(0)]);
  }

  /** `navigator.credentials.create()` */
  create(options: { challenge: string; user: { id: string } }, faults: Faults = {}) {
    this.userHandle = options.user.id;
    const id = Buffer.from(this.id, "base64url");
    const credential = Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, this.cosePublicKey]);
    const attestationObject = cbor(
      new Map<string, Cbor>([
        ["fmt", faults.attestation?.fmt ?? "none"],
        ["attStmt", faults.attestation?.attStmt ?? new Map()],
        ["authData", this.authData(faults, credential)],
      ]),
    );
    return this.answer({
      clientDataJSON: b64(this.clientData("webauthn.create", options.challenge, faults)),
      attestationObject: b64(attestationObject),
      transports: ["internal", "made-up"],
    });
  }

  /** `navigator.credentials.get()` */
  get(options: { challenge: string }, faults: Faults = {}) {
    this.counter++;
    const clientData = this.clientData("webauthn.get", options.challenge, faults);
    const authData = this.authData(faults);
    const userHandle = faults.userHandle === undefined ? this.userHandle : faults.userHandle;
    return this.answer({
      clientDataJSON: b64(clientData),
      authenticatorData: b64(authData),
      signature: b64(sign("sha256", Buffer.concat([authData, sha(clientData)]), this.key)),
      ...(userHandle === null ? {} : { userHandle }),
    });
  }

  private answer(response: Record<string, unknown>) {
    return { id: this.id, rawId: this.id, type: "public-key" as const, response, clientExtensionResults: {} };
  }
}
