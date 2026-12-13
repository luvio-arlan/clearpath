export function segmentIndex(key: string, position: number, count: number): number | null {
  if (count < 1) return null;
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
      return (position + count - 1) % count;
    case "ArrowRight":
    case "ArrowDown":
      return (position + 1) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
