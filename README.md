# stocks-race-24h b188 — DCA waktu

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b188/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b188/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Bot long-only yang menyebar pembelian secara terjadwal, bukan menebak satu titik masuk.
Enam chunk sebesar $141 dibeli tiap 111 bar mulai bar 36, masing-masing dibagi ke
NVDAX, QQQX, SPYX, dan TSLAX dengan bobot 35/29/23/13 persen, sehingga target totalnya
$846 dari saldo awal $1000. Posisi tiap simbol dibatasi 50% equity dan kas sebesar $42
disisihkan khusus untuk pacer.

Pacer kecil membalik leg SPYX senilai $6 tiap 45 bar mulai bar 120 sampai jumlah trade
terisi mencapai 26. Semua leg DCA ditahan sepanjang jendela lalu dijual penuh mulai
bar 1302. Strategi ini deterministik: jadwal, bobot, dan client_id semuanya tetap,
dan qty tiap leg dilacak dari fill berdasarkan client_id.
