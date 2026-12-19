export function segmentIndex(key: string, position: number, count: number, disabled: readonly boolean[] = []): number | null {
  if (count < 1) return null;
  let step: number;
  switch (key) {
    case "Home":
      position = -1;
      step = 1;
      break;
    case "End":
      position = count;
      step = -1;
      break;
    case "ArrowLeft":
    case "ArrowUp":
      step = -1;
      break;
    case "ArrowRight":
    case "ArrowDown":
      step = 1;
      break;
    default:
      return null;
  }
  for (let i = 0; i < count; i++) {
    position = (position + step + count) % count;
    if (!disabled[position]) return position;
  }
  return null;
}
