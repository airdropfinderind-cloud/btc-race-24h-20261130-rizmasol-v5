// Kandidat A-v5 — A v1 murni + Flat-Bar Freeze SAJA (uji ablasi TERAKHIR)
// A v1 (EMA 30/120 cross murni): +$5,62 / 8 trade / DD 1,18% / fee 2x +$2,42.
// A-v4 (Freeze + Hard SL + Trailing + Wave Lock): +$2,87 — NO-GO.
// Dekomposisi Gemini dari tabel per-blok A-v4: blok 4–14 membaik +$3,84
// (di fase itu HANYA Freeze yang aktif — Hard SL tidak pernah terpicu,
// trailing belum armed), sedangkan blok 15–22 memburuk -$6,59 (Trailing +
// Wave Lock). A-v5 mengisolasi Freeze SAJA, tanpa SL/trailing/Wave Lock.
// PERUBAHAN DARI A v1: HANYA 1 baris logika — update EMA hanya saat raw
// close BERUBAH dari bar sebelumnya (banding bigint, eksak). 0 parameter
// baru, 0 stop-loss, 0 trailing, 0 Wave Lock, 0 filter entry baru,
// FAST/SLOW tetap 30/120, seed tetap (above tetap null di akhir seed).
// Bot long-only, satu posisi, full-size, frekuensi rendah.
// Logika: baca satu bar 1-menit (hello/batch/orders/bar) per batch lewat
// shim makefun-bars.ts. Dari close tiap bar dihitung EMA 30 dan EMA 120.
// Beli penuh saat EMA 30 di atas EMA 120, jual semua saat cross balik.
// Tidak ada trade selama 120 bar pertama (seed EMA), tidak ada trade
// saat kondisi tidak berubah — jadi jumlah trade kecil dan biaya rendah.
// Deterministik: tanpa jam dinding, tanpa random, tanpa network, tanpa
// file di luar repo. Seed EMA = rata-rata N close pertama.

import { runBars } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const FAST_N = 30;
const SLOW_N = 120;
const MAX_SLIPPAGE_BPS = 100;
// Min notional harness: 100 USDC = 100_000_000 unit (quote_scale 6).
const MIN_NOTIONAL = 100_000_000n;

const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
let above: boolean | null = null;
// A-v5 — SATU-SATUNYA state baru: raw close bar sebelumnya (bigint, eksak).
let prevCloseRaw: bigint | null = null;

function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return [];
    // price_scale 5: harga USD = close raw / 1e5.
    const price = Number(closeRaw) / 100000;

    // Fase seed: kumpulkan close sampai EMA lambat punya rata-rata awal.
    if (emaSlow === null) {
      closes.push(price);
      if (closes.length === FAST_N) emaFast = mean(closes);
      if (closes.length === SLOW_N) emaSlow = mean(closes);
      prevCloseRaw = closeRaw;
      return [];
    }

    // A-v5 — SATU-SATUNYA PERUBAHAN LOGIKA DARI A v1 (Flat-Bar Freeze):
    // update EMA hanya saat raw close BERUBAH dari bar sebelumnya.
    // Bar flat (354/1.440 bar dev, 24,6%) dilewati: EMA tidak ditarik
    // mendekati harga flat berulang-ulang, jadi cross palsu berkurang.
    if (closeRaw !== prevCloseRaw) {
      // Update EMA dengan alpha standar 2 / (N + 1).
      const alphaFast = 2 / (FAST_N + 1);
      const alphaSlow = 2 / (SLOW_N + 1);
      emaFast = price * alphaFast + (emaFast as number) * (1 - alphaFast);
      emaSlow = price * alphaSlow + (emaSlow as number) * (1 - alphaSlow);
      prevCloseRaw = closeRaw;
    }

    const nowAbove = (emaFast as number) > (emaSlow as number);
    const held = (state.positions.get(SYMBOL)?.qty ?? 0n) > 0n;
    const changed = above === null || nowAbove !== above;
    above = nowAbove;
    if (!changed) return [];

    // Sinyal beli: cross ke atas, belum pegang, cash cukup.
    if (nowAbove && !held && state.cash >= MIN_NOTIONAL) {
      return [
        {
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: state.cash,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    // Sinyal jual: cross ke bawah, sedang pegang — jual semua.
    if (!nowAbove && held) {
      const qty = state.positions.get(SYMBOL)?.qty ?? 0n;
      if (qty > 0n) {
        return [
          {
            side: "sell",
            symbol: SYMBOL,
            qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          },
        ];
      }
    }
    return [];
  },
});
