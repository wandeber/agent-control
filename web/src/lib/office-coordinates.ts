// Room animations and SVG overlays use CSS pixels inside the scaled canvas.
export function officeCoordinates(element: HTMLElement) {
  const bounds = element.getBoundingClientRect();
  const scale = element.offsetWidth && bounds.width ? bounds.width / element.offsetWidth : 1;
  return {
    scale,
    x: (left: number) => (left - bounds.left) / scale - element.clientLeft,
    y: (top: number) => (top - bounds.top) / scale - element.clientTop
  };
}
