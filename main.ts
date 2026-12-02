// b188 — DCA-waktu: enam chunk terjadwal ke empat simbol, pacer SPYX kecil,
// semua leg ditahan lalu dijual penuh di akhir jendela. Long only, deterministik.
import { runBars } from './vendor/makefun-bars.ts';
import type { OrderInput } from './vendor/makefun-bars.ts';

const BUY_SLIP = 60;
const SELL_SLIP = 120;
const MAX_ORDERS = 16;
const CHUNK = 141_000_000n; // $141 per chunk, enam chunk = $846 target total
const FIRST_CHUNK_BAR = 36;
const CHUNK_GAP = 111;
const CHUNK_COUNT = 6;
const EXIT_BAR = 1302;
const PACER_NOTIONAL = 6_000_000n; // $6
const PACER_FIRST_BAR = 120;
const PACER_GAP = 45;
const PACER_RESERVE = 42_000_000n; // $42 kas khusus pacer, tidak dipakai DCA
const PACER_TRADE_TARGET = 26;
const MIN_BUY = 1_000_000n; // lewati buy yang terpotong di bawah $1

// Bobot tiap chunk (persen, total 100).
const WEIGHTS: ReadonlyArray<readonly [string, bigint]> = [
  ['NVDAX', 35n],
  ['QQQX', 29n],
  ['SPYX', 23n],
  ['TSLAX', 13n],
];
const PACER_SYMBOL = 'SPYX';

interface LegMeta {
  kind: 'dca' | 'pacer';
  symbol: string;
  side: 'buy' | 'sell';
}

// Qty leg yang sudah terisi, dilacak terpisah antara DCA dan pacer.
const dcaQty = new Map<string, bigint>();
const pacerQty = new Map<string, bigint>();
// Order terkirim yang fill-nya belum kembali, diindeks client_id.
const pending = new Map<string, LegMeta>();
let filledTrades = 0;

function legQty(map: Map<string, bigint>, symbol: string): bigint {
  return map.get(symbol) ?? 0n;
}

function addLeg(map: Map<string, bigint>, symbol: string, delta: bigint): void {
  const next = legQty(map, symbol) + delta;
  map.set(symbol, next > 0n ? next : 0n);
}

await runBars({
  onBatch(state, batch) {
    // Catat fill dulu: hitung trade terisi dan sesuaikan qty leg via client_id.
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
      const meta = pending.get(fill.client_id);
      if (meta === undefined) continue;
      pending.delete(fill.client_id);
      if (fill.status !== 'filled') continue;
      const map = meta.kind === 'dca' ? dcaQty : pacerQty;
      const qty = BigInt(fill.qty);
      addLeg(map, meta.symbol, meta.side === 'buy' ? qty : -qty);
    }

    const bar = batch.seq - state.warmupBars;
    if (bar < 0 || state.warmingUp) return [];

    const orders: OrderInput[] = [];
    let spentThisBar = 0n;

    // Ruang posisi per simbol: cap 50% equity sendiri dan weightRoom harness.
    const roomFor = (symbol: string): bigint => {
      const held = state.positions.get(symbol)?.qty ?? 0n;
      const ownRoom = (state.equity * 50n) / 100n - state.value(symbol, held);
      const harnessRoom = state.weightRoom(symbol);
      const room = ownRoom < harnessRoom ? ownRoom : harnessRoom;
      return room > 0n ? room : 0n;
    };

    const pushBuy = (
      kind: 'dca' | 'pacer',
      symbol: string,
      want: bigint,
      cashCap: bigint,
      clientId: string,
    ): void => {
      if (orders.length >= MAX_ORDERS) return;
      let amount = want;
      const room = roomFor(symbol);
      if (amount > room) amount = room;
      if (amount > cashCap) amount = cashCap;
      if (amount < MIN_BUY) return;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_SLIP,
        client_id: clientId,
      });
      pending.set(clientId, { kind, symbol, side: 'buy' });
      spentThisBar += amount;
    };

    const pushSellFullLeg = (
      kind: 'dca' | 'pacer',
      symbol: string,
      qty: bigint,
      clientId: string,
    ): void => {
      if (orders.length >= MAX_ORDERS || qty <= 0n) return;
      // Jangan dobel: leg yang sell-nya masih pending tidak dijual lagi.
      for (const meta of pending.values()) {
        if (meta.kind === kind && meta.symbol === symbol && meta.side === 'sell') return;
      }
      orders.push({
        side: 'sell',
        symbol,
        qty,
        max_slippage_bps: SELL_SLIP,
        client_id: clientId,
      });
      pending.set(clientId, { kind, symbol, side: 'sell' });
    };

    // Fase keluar: jual penuh tiap leg DCA dan leg pacer yang masih dipegang.
    // Sell yang ditolak dicoba lagi bar berikut karena qty leg belum berubah.
    if (bar >= EXIT_BAR) {
      for (const [symbol] of WEIGHTS) {
        pushSellFullLeg('dca', symbol, legQty(dcaQty, symbol), `b188-exit-${symbol}-${bar}`);
      }
      pushSellFullLeg('pacer', PACER_SYMBOL, legQty(pacerQty, PACER_SYMBOL), `b188-exit-pacer-${bar}`);
      return orders.slice(0, MAX_ORDERS);
    }

    // DCA: satu chunk per bar terjadwal, dibagi menurut bobot, sisakan reserve pacer.
    if (
      bar >= FIRST_CHUNK_BAR &&
      (bar - FIRST_CHUNK_BAR) % CHUNK_GAP === 0 &&
      (bar - FIRST_CHUNK_BAR) / CHUNK_GAP < CHUNK_COUNT
    ) {
      const chunkIdx = (bar - FIRST_CHUNK_BAR) / CHUNK_GAP;
      for (const [symbol, pct] of WEIGHTS) {
        const want = (CHUNK * pct) / 100n;
        const cashCap = state.cash - PACER_RESERVE - spentThisBar;
        pushBuy('dca', symbol, want, cashCap > 0n ? cashCap : 0n, `b188-dca-${chunkIdx}-${symbol}`);
      }
    }

    // Pacer: flip SPYX $6 tiap 45 bar mulai bar 120 sampai trade terisi cukup.
    // Kosong -> buy $6 dari reserve; pegang leg -> jual penuh leg pacer.
    if (
      bar >= PACER_FIRST_BAR &&
      (bar - PACER_FIRST_BAR) % PACER_GAP === 0 &&
      filledTrades < PACER_TRADE_TARGET
    ) {
      const held = legQty(pacerQty, PACER_SYMBOL);
      if (held > 0n) {
        pushSellFullLeg('pacer', PACER_SYMBOL, held, `b188-pacer-sell-${bar}`);
      } else if (
        roomFor(PACER_SYMBOL) >= PACER_NOTIONAL &&
        state.cash - spentThisBar >= PACER_NOTIONAL
      ) {
        // Pacer hanya masuk penuh $6; leg parsial mengacaukan paritas flip.
        pushBuy('pacer', PACER_SYMBOL, PACER_NOTIONAL, PACER_NOTIONAL, `b188-pacer-buy-${bar}`);
      }
    }

    return orders.slice(0, MAX_ORDERS);
  },
});
