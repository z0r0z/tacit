// The two hint functions SP1 implements in Rust (gnark-ffi/src/koalabear.rs), here in C so the Go prover links without a Rust build.
// They are witness HINTS: the circuit's constraints check their results, so a mistake here makes proving fail, never a false pass.
#include <stdint.h>
#define P 2130706433ULL
#define W 3ULL
static uint64_t fpow(uint64_t a, uint64_t e) { uint64_t r = 1; for (; e; e >>= 1) { if (e & 1) r = r * a % P; a = a * a % P; } return r; }
static void emul(const uint64_t a[4], const uint64_t b[4], uint64_t out[4]) {
  uint64_t t[4] = {0, 0, 0, 0};
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
    uint64_t v = a[i] * b[j] % P;
    if (i + j >= 4) v = v * W % P;
    t[(i + j) % 4] = (t[(i + j) % 4] + v) % P;
  }
  for (int i = 0; i < 4; i++) out[i] = t[i];
}
uint32_t koalabearinv(uint32_t a) { return (uint32_t)fpow(a % P, P - 2); }
uint32_t koalabearextinv(uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t i) {
  uint64_t x[4] = {a % P, b % P, c % P, d % P}, r[4] = {1, 0, 0, 0};
  unsigned __int128 e = (unsigned __int128)(P * P) * (P * P) - 2;
  for (; e; e >>= 1) { if (e & 1) emul(r, x, r); emul(x, x, x); }
  return (uint32_t)r[i];
}
