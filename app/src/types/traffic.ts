/** 主窗口向 macOS 绘制层传递的像素几何，不包含原始流量样本。 */
export interface TrafficLayer {
  color: number;
  runs: number[][];
  // offset, y, and the two control ordinates of the timing function to the next sample.
  keys: [number, number, number, number][];
}

export interface TrafficFrame {
  bounds: [number, number, number, number];
  viewport: [number, number];
  mid: number;
  head: number;
  shift: number;
  advance: number;
  scroll: number;
  duration: number;
  lines: TrafficLayer[];
}
