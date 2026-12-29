/** The loaded `node-crypto.wasm`, apart from its loader: `util` asks it and the loader takes `util`. */

type Fn = (...args: never[]) => unknown;
/** What the asset exports: Node's functions and classes by their `node:crypto` name. */
export interface NodeCrypto {
  readonly Cipheriv: Fn;
  readonly Decipheriv: Fn;
  readonly DiffieHellman: Fn;
  readonly DiffieHellmanGroup: Fn;
  readonly ECDH: Fn;
  /** The class of the certificates C++ makes; `X509Certificate`'s members. */
  readonly InternalX509Certificate: Fn;
  readonly KeyObject: Fn;
  readonly Sign: Fn;
  readonly Verify: Fn;
  readonly X509Certificate: Fn;
  readonly createCipheriv: Fn;
  readonly createDecipheriv: Fn;
  readonly createDiffieHellman: Fn;
  readonly createDiffieHellmanGroup: Fn;
  readonly createECDH: Fn;
  readonly createHash: Fn;
  readonly createHmac: Fn;
  readonly createPrivateKey: Fn;
  readonly createPublicKey: Fn;
  readonly createSecretKey: Fn;
  readonly createSign: Fn;
  readonly createVerify: Fn;
  readonly diffieHellman: Fn;
  readonly generateKey: Fn;
  readonly generateKeyPair: Fn;
  readonly generateKeyPairSync: Fn;
  readonly generateKeySync: Fn;
  readonly getCipherInfo: Fn;
  readonly getCiphers: Fn;
  readonly getCurves: Fn;
  readonly getHashes: Fn;
  readonly hash: Fn;
  readonly hkdf: Fn;
  readonly hkdfSync: Fn;
  readonly pbkdf2: Fn;
  readonly pbkdf2Sync: Fn;
  readonly privateDecrypt: Fn;
  readonly privateEncrypt: Fn;
  readonly publicDecrypt: Fn;
  readonly publicEncrypt: Fn;
  readonly scrypt: Fn;
  readonly scryptSync: Fn;
  readonly sign: Fn;
  readonly verify: Fn;
  /** `node:tls`, made anew by each call. */
  readonly tls: () => Record<string, unknown>;
  readonly isKeyObject: (value: unknown) => boolean;
  /** Node's `createHmac` key check: a secret `KeyObject`'s bytes, any other type its error. */
  readonly secretKeyBytes: (key: unknown) => Uint8Array;
}

let loaded: NodeCrypto | undefined;
/** The loaded asset, or `undefined` while no call has needed it: then no `KeyObject` exists. */
export const loadedNodeCrypto = (): NodeCrypto | undefined => loaded;
export const setLoadedNodeCrypto = (asset: NodeCrypto): void => {
  loaded = asset;
};
/** Node's `isKeyObject`. */
export const isKeyObject = (value: unknown): boolean => loaded?.isKeyObject(value) === true;
