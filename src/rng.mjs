// 确定性伪随机数：台架全部合成噪声都走这里，保证同种子可复演。
export function makeRng(seed) {
  let a = seed >>> 0
  return {
    seed: a,
    next() {
      a |= 0
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    },
    // 以 bound 为对称误差界的均匀噪声，模拟传感器声明的 ±errLux。
    noise(bound) {
      return (this.next() * 2 - 1) * bound
    },
  }
}
