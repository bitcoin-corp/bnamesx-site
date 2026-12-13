/*
 * bNamesX: buy a listed OpNS name from bnamesx.com through the connected BRC-100 wallet (13 Dec 2026).
 *
 * The site never holds a key and never signs. It builds the purchase with @1sat/actions buyOrdinal and hands it to the
 * wallet, which shows its own purchase sheet and pay sheet (bWalletX: the 1Sat permission module, gated by
 * pModuleSpendGate). Before anything is asked of the wallet, the same checks bWalletX's own Name Store runs
 * (bwalletX src/mobile/names/opnsBuy.ts, opnsBuyPrice.ts, market/ordlockVersion.ts, market/walletOutpoint.ts):
 *  1. the listing is an OrdLock v2 contract (v1 was retired; it is never bought);
 *  2. the contract's payout equals the price the buyer saw and approved, no marketplace fee is added;
 *  3. the coin for sale carries THE name: an application/op-ns inscription whose origin is the name's registered
 *     origin and whose content is the name.
 * Anything that can't be read refuses. The BEEF that was checked is the one handed to the purchase.
 */
import { Beef, LockingScript, P2PKH, Utils, type WalletInterface } from '@bsv/sdk';
import { OrdLock, OrdLockV2 } from '@1sat/templates';
import { buyOrdinal, createContext, type OneSatContext } from '@1sat/actions';
import { OneSatServices } from '@1sat/client';

const TRY_AGAIN = 'Try again in a moment.';
const CANT_CHECK_CONTRACT = `Couldn't check this listing's contract. ${TRY_AGAIN}`;
const CANT_CHECK_NAME = `Couldn't check which name this listing is. ${TRY_AGAIN}`;
export const V1_LISTING =
  'This is an old OrdLock v1 listing. 1Sat retired v1 (the name went back to the seller), so it can’t be bought.';
export const PRICE_MISMATCH =
  "This listing's contract asks for a different price than the one shown, so it wasn't bought. Nothing was spent.";
export const notTheName = (name: string) =>
  `This listing isn't the name "${name}": the coin for sale is a different inscription. Not buying it.`;

const NAME_RE = /^[a-z0-9-]{1,64}$/;

let services: OneSatServices | undefined;
const svc = () => (services ??= new OneSatServices('main'));

/** The 1Sat APIs use txid_vout; the wallet's createAction only parses txid.vout. */
export const walletOutpoint = (outpoint: string): string => {
  const m = /^([0-9a-fA-F]{64})[._](\d+)$/.exec(outpoint.trim());
  if (!m) throw new Error(CANT_CHECK_CONTRACT);
  return `${m[1].toLowerCase()}.${m[2]}`;
};
const sameOutpoint = (a: string, b: string) => a.replace('_', '.').toLowerCase() === b.replace('_', '.').toLowerCase();

/** The payout an OrdLock v2 listing demands, or throws. */
export const payoutOf = (script: LockingScript): { sats: number; payee?: string } => {
  let v2: ReturnType<typeof OrdLockV2.decode> | undefined;
  try {
    v2 = OrdLockV2.decode(script);
  } catch {
    v2 = undefined;
  }
  if (!v2) {
    let v1 = false;
    try {
      v1 = !!OrdLock.decode(script);
    } catch {
      v1 = false;
    }
    throw new Error(v1 ? V1_LISTING : CANT_CHECK_CONTRACT);
  }
  try {
    const r = new Utils.Reader(v2.payout);
    const sats = r.readUInt64LEBn().toNumber();
    const out = LockingScript.fromBinary(r.read(r.readVarIntNum()));
    if (!Number.isSafeInteger(sats) || sats <= 0 || BigInt(sats) !== v2.price) throw new Error('bad');
    const c = out.chunks;
    const payee =
      c.length === 5 && c[2]?.data?.length === 20 && out.toHex() === new P2PKH().lock(c[2].data).toHex()
        ? Utils.toBase58Check(c[2].data, [0])
        : undefined;
    return { sats, payee };
  } catch {
    throw new Error(CANT_CHECK_CONTRACT);
  }
};

/** Throws unless the coin at `outpoint` carries the OpNS name `name`. Returns its origin. */
export const assertListedName = async (outpoint: string, name: string): Promise<string> => {
  const s = svc();
  let held: { origin?: string; contentType?: string };
  let registered: string | undefined;
  try {
    const [meta, reg] = await Promise.all([s.ordfs.getMetadata(outpoint, -2), s.opns.getOrigin(name)]);
    held = meta as { origin?: string; contentType?: string };
    registered = (reg as { outpoint?: string } | null)?.outpoint;
  } catch {
    throw new Error(CANT_CHECK_NAME);
  }
  const origin = held?.origin;
  if (!origin || !registered) throw new Error(CANT_CHECK_NAME);
  if ((held.contentType ?? '').split(';')[0].trim() !== 'application/op-ns' || !sameOutpoint(origin, registered))
    throw new Error(notTheName(name));
  let text: string;
  try {
    const c = await s.ordfs.getContent(origin);
    text = new TextDecoder().decode(c.data).trim().toLowerCase();
  } catch {
    throw new Error(CANT_CHECK_NAME);
  }
  if (text !== name) throw new Error(notTheName(name));
  return origin;
};

/*
 * buyOrdinal declares a fixed unlock length for the listing input, but the v2 purchase unlock carries every output
 * after the first two (the wallet's change too), so the real script can be longer and the wallet rejects it.
 * Declaring more only funds a slightly larger fee (bwalletX market/walletOutpoint.ts withUnlockRoom).
 */
const MAX_CHANGE_OUTPUTS = 8;
const P2PKH_OUTPUT_BYTES = 34;
const SLACK = 64;
const varIntSize = (n: number) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9);
const pushSize = (n: number) => n + (n < 0x4c ? 1 : n <= 0xff ? 2 : n <= 0xffff ? 3 : 5);
const serOutput = (hexLen: number) => 8 + varIntSize(hexLen / 2) + hexLen / 2;
type CreateArgs = {
  description?: string;
  inputBEEF?: number[] | Uint8Array;
  inputs?: Array<{ outpoint: string; unlockingScriptLength?: number }>;
  outputs?: Array<{ lockingScript: string }>;
};
const withUnlockRoom = (args: CreateArgs, outpoint: string, lockLen: number): CreateArgs => {
  const outs = args.outputs ?? [];
  if (outs.length < 2) return args;
  const first = serOutput(outs[0].lockingScript.length);
  const rest =
    outs.slice(2).reduce((n, o) => n + serOutput(o.lockingScript.length), 0) + MAX_CHANGE_OUTPUTS * P2PKH_OUTPUT_BYTES;
  const preimage = 4 + 32 + 32 + 36 + varIntSize(lockLen) + lockLen + 8 + 4 + 32 + 4 + 4;
  const bound = pushSize(first) + pushSize(rest) + pushSize(preimage) + 1 + SLACK;
  return {
    ...args,
    inputs: args.inputs?.map((i) =>
      i.outpoint === outpoint && (i.unlockingScriptLength ?? 0) < bound ? { ...i, unlockingScriptLength: bound } : i,
    ),
  };
};
/** buyOrdinal swallows a wallet refusal into 'unknown-error'; the proxy keeps the wallet's own words for the buyer. */
type Seen = { error?: unknown };
const roomyWallet = (wallet: WalletInterface, outpoint: string, lockLen: number, seen: Seen): WalletInterface =>
  new Proxy(wallet, {
    get(target, prop, receiver) {
      if (prop === 'createAction')
        return async (args: CreateArgs, originator?: string) => {
          try {
            return await target.createAction(withUnlockRoom(args, outpoint, lockLen) as never, originator);
          } catch (e) {
            seen.error = e;
            throw e;
          }
        };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });

export type Step = 'checking' | 'approve' | 'done';

/**
 * Buy the listed name `name` at `outpoint` for exactly `approvedSats` (the price the buyer saw). Resolves to the txid.
 * The wallet asks the buyer to approve; a refusal there rejects with the wallet's own error.
 */
export const buyName = async (
  wallet: WalletInterface,
  rawOutpoint: string,
  rawName: string,
  approvedSats: number,
  onStep: (s: Step) => void = () => {},
): Promise<string> => {
  const name = String(rawName).trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new Error(notTheName(String(rawName)));
  if (!Number.isSafeInteger(approvedSats) || approvedSats <= 0) throw new Error(CANT_CHECK_CONTRACT);
  onStep('checking');
  const outpoint = walletOutpoint(rawOutpoint);
  const [txid, vout] = outpoint.split('.');
  let beef: Beef;
  try {
    beef = await svc().getBeefForTxid(txid);
  } catch {
    throw new Error(CANT_CHECK_CONTRACT);
  }
  const out = beef.findTxid(txid)?.tx?.outputs[Number(vout)];
  if (!out) throw new Error(CANT_CHECK_CONTRACT);
  const payout = payoutOf(out.lockingScript);
  if (payout.sats !== approvedSats) throw new Error(PRICE_MISMATCH);
  const origin = await assertListedName(outpoint, name);
  onStep('approve');
  const seen: Seen = {};
  const ctx: OneSatContext = createContext(roomyWallet(wallet, outpoint, out.lockingScript.toBinary().length, seen), {
    services: svc(),
    chain: 'main',
  });
  const res = await buyOrdinal.execute(ctx, {
    outpoint,
    inputBEEF: beef.toBinary(),
    origin,
    name,
    contentType: 'application/op-ns',
    basket: 'opns',
    tags: ['opns'],
    usePermissionModule: true,
  } as never);
  const r = res as { txid?: string; error?: unknown };
  if (r.error || !r.txid) {
    const w = seen.error as { message?: unknown; code?: unknown } | undefined;
    const msg = w && typeof w.message === 'string' && w.message ? w.message : '';
    throw Object.assign(new Error(msg || 'The purchase did not go through. Nothing was spent.'), {
      fromWallet: !!w,
      code: w?.code,
    });
  }
  onStep('done');
  return r.txid;
};

/** The names in the connected wallet's Names basket (bWalletX keeps them in "opns"). Listed ones are marked. */
export const myNames = async (wallet: WalletInterface): Promise<Array<{ name: string; listed: boolean }>> => {
  const r = await wallet.listOutputs({ basket: 'opns', includeTags: true, includeCustomInstructions: true, limit: 1000 });
  const seen = new Map<string, boolean>();
  for (const o of r.outputs ?? []) {
    let n = o.tags?.find((t) => t.startsWith('name:'))?.slice(5);
    if (!n && o.customInstructions) {
      try {
        const c = JSON.parse(o.customInstructions) as { name?: unknown };
        if (typeof c.name === 'string') n = c.name;
      } catch {
        /* not ours to read */
      }
    }
    n = n?.trim().toLowerCase();
    if (!n || !NAME_RE.test(n)) continue;
    const listed = !!o.tags?.some((t) => t.startsWith('ordlock'));
    seen.set(n, (seen.get(n) ?? false) || listed);
  }
  return [...seen].map(([name, listed]) => ({ name, listed })).sort((a, b) => a.name.localeCompare(b.name));
};
