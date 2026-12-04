// Remove do "som do PC" transmitido o áudio da própria chamada (as vozes que o app toca),
// pra quem está na ligação não se ouvir de volta. Funciona no Windows 10, onde o sistema
// não consegue excluir o áudio do próprio app da captura.
//
// Entrada 0: som do PC capturado (estéreo).  Entrada 1: referência = exatamente o que o app tocou.
// Como a captura é digital, o eco é praticamente a referência atrasada e com ganho.
// 1) estima o atraso por correlação cruzada (em taxa reduzida);
// 2) filtro adaptativo NLMS curto em volta desse atraso, um por canal, subtrai o eco.
class EchoCancelProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.N = 128;                         // taps do filtro
    this.mu = 0.3;                        // passo de adaptação
    this.maxDelay = 12000;                // 250 ms @ 48 kHz
    this.R = 32768;                       // buffer circular da referência
    this.ref = new Float32Array(this.R);
    this.t = 0;                           // contador de amostras
    this.delay = 2400;                    // chute inicial (50 ms)
    this.w = [new Float32Array(this.N), new Float32Array(this.N)];
    this.energy = 0;                      // energia da janela de referência usada no filtro
    // estimativa de atraso em taxa reduzida (48k / 8 = 6k)
    this.D = 8;
    this.dl = 4096;
    this.dRef = new Float32Array(this.dl);
    this.dCap = new Float32Array(this.dl);
    this.dPos = 0; this.accR = 0; this.accC = 0; this.accN = 0;
    this.sinceEst = 0;
    this.locked = false;
    this.env = 0;
    this.duckAmt = 0.8;                   // quanto abaixar a transmissão quando alguém da chamada fala (0..1)
    this.duckGain = 1;
    this.port.onmessage = e => { if (e.data && typeof e.data.duck === 'number') this.duckAmt = Math.max(0, Math.min(1, e.data.duck)); };
  }
  r(i) { return this.ref[i & (this.R - 1)]; }
  recomputeEnergy() {
    const d0 = this.delay - (this.N >> 1);
    let e = 0;
    for (let k = 0; k < this.N; k++) { const v = this.r(this.t - d0 - k); e += v * v; }
    this.energy = e;
  }
  estimateDelay() {
    const W = 1536, maxLag = Math.floor(this.maxDelay / this.D), L = this.dl;
    const end = this.dPos;
    let refPow = 0;
    for (let i = 0; i < W + maxLag; i++) { const v = this.dRef[(end - 1 - i + L * 4) % L]; refPow += v * v; }
    if (refPow < 1e-4) return;            // ninguém falando: nada a estimar
    let best = 0, bestLag = -1, capPow = 0;
    for (let i = 0; i < W; i++) { const v = this.dCap[(end - 1 - i + L * 4) % L]; capPow += v * v; }
    if (capPow < 1e-8) return;
    for (let lag = 0; lag < maxLag; lag++) {
      let s = 0, rp = 0;
      for (let i = 0; i < W; i++) {
        const c = this.dCap[(end - 1 - i + L * 4) % L];
        const rv = this.dRef[(end - 1 - i - lag + L * 4) % L];
        s += c * rv; rp += rv * rv;
      }
      if (rp <= 1e-9) continue;
      const corr = s / Math.sqrt(rp * capPow);
      if (corr > best) { best = corr; bestLag = lag; }
    }
    if (bestLag < 0 || best < 0.25) return; // eco não encontrado (ex.: Windows 11 já excluiu)
    const nd = bestLag * this.D;
    if (!this.locked || Math.abs(nd - this.delay) > this.N / 3) {
      const shift = nd - this.delay;
      this.delay = Math.max(this.N, Math.min(this.maxDelay, nd));
      // mantém o que já aprendeu se o salto for pequeno; senão recomeça
      for (const w of this.w) {
        if (Math.abs(shift) < this.N / 2) {
          const c = w.slice(); w.fill(0);
          for (let k = 0; k < this.N; k++) { const j = k - shift; if (j >= 0 && j < this.N) w[k] = c[j]; }
        } else w.fill(0);
      }
      this.locked = true;
      this.recomputeEnergy();
    }
  }
  process(inputs, outputs) {
    const cap = inputs[0], refIn = inputs[1], out = outputs[0];
    if (!out || !out.length) return true;
    const n = out[0].length;
    const capL = cap && cap[0] ? cap[0] : null;
    const capR = cap && cap[1] ? cap[1] : capL;
    const refCh = refIn && refIn.length ? refIn : null;
    const N = this.N, mu = this.mu, M = this.R - 1, ref = this.ref;
    for (let i = 0; i < n; i++) {
      // referência mono
      let rv = 0;
      if (refCh) { for (let c = 0; c < refCh.length; c++) rv += refCh[c][i]; rv /= refCh.length; }
      const t = this.t;
      this.ref[t & M] = rv;
      const d0 = this.delay - (N >> 1);
      // energia deslizante da janela [t-d0-N+1, t-d0]
      const newest = this.r(t - d0), oldest = this.r(t - d0 - N);
      this.energy += newest * newest - oldest * oldest;
      if (this.energy < 0) this.energy = 0;
      const xl = capL ? capL[i] : 0, xr = capR ? capR[i] : 0;
      const capIn = [xl, xr];
      const adapt = this.energy > 1e-5;
      const norm = mu / (this.energy + 1e-4);
      // atenuação (como a do Discord): abaixa o som do PC enquanto alguém da chamada fala,
      // o que some com o resto do eco que o filtro não tirou. Ataque rápido, volta suave (~0,4 s).
      const a = rv < 0 ? -rv : rv;
      this.env = a > this.env ? a : this.env * 0.99995;
      const target = 1 - this.duckAmt * Math.min(1, this.env / 0.008);
      this.duckGain += (target - this.duckGain) * (target < this.duckGain ? 0.01 : 0.0004);
      const duck = this.duckGain;
      for (let ch = 0; ch < 2; ch++) {
        const w = this.w[ch];
        let y = 0;
        for (let k = 0; k < N; k++) y += w[k] * ref[(t - d0 - k) & M];
        const e = capIn[ch] - y;
        if (adapt) {
          const g = norm * e;
          for (let k = 0; k < N; k++) w[k] += g * ref[(t - d0 - k) & M];
        }
        if (out[ch]) out[ch][i] = e * duck;
      }
      // estimativa de atraso
      this.accR += rv; this.accC += (xl + xr) * 0.5; this.accN++;
      if (this.accN === this.D) {
        this.dRef[this.dPos % this.dl] = this.accR / this.D;
        this.dCap[this.dPos % this.dl] = this.accC / this.D;
        this.dPos++; this.accR = this.accC = 0; this.accN = 0;
      }
      this.t = (this.t + 1) & 0x3fffffff;
    }
    this.sinceEst += n;
    if (this.sinceEst >= 24000) { this.sinceEst = 0; this.estimateDelay(); }
    return true;
  }
}
registerProcessor('nc-echo-cancel', EchoCancelProcessor);
