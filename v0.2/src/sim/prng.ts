/**
 * 可序列化 sfc32 确定性伪随机数生成器
 * 禁止在仿真与地形生成中使用 Math.random()，确保同版本确定性复现与存档恢复。
 */
export class SeededPRNG {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    // SplitMix32 预热初始化 4 个状态槽
    let s = seed >>> 0;
    const nextInit = () => {
      s = (s + 0x9e3779b9) >>> 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = nextInit();
    this.b = nextInit();
    this.c = nextInit();
    this.d = nextInit();
  }

  static fromState(state: [number, number, number, number]): SeededPRNG {
    const rng = new SeededPRNG(1);
    [rng.a, rng.b, rng.c, rng.d] = state;
    return rng;
  }

  getState(): [number, number, number, number] {
    return [this.a, this.b, this.c, this.d];
  }

  /** 返回 [0, 1) 均匀分布浮点数 */
  next(): number {
    this.a >>>= 0;
    this.b >>>= 0;
    this.c >>>= 0;
    this.d >>>= 0;
    let t = (this.a + this.b) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.d = (this.d + 1) | 0;
    t = (t + this.d) | 0;
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}
