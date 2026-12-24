// Analytic critical damping. x in CSS pixels, velocity in px/s, elapsed in s.
// Keeping velocity when retargeting avoids a pause when reversing a slide.
export function spring(
  x: number,
  velocity: number,
  target: number,
  elapsed: number,
) {
  const frequency = 23;
  const distance = x - target;
  const coefficient = velocity + frequency * distance;
  const decay = Math.exp(-frequency * elapsed);
  return {
    x: target + (distance + coefficient * elapsed) * decay,
    velocity: (velocity - frequency * coefficient * elapsed) * decay,
  };
}

export function dragOffset(x: number, width: number) {
  if (x >= 0) return Math.min(width, x);
  return (12 * x) / (48 - x);
}

export function shouldDismiss(x: number, velocity: number, width: number) {
  // A flick counts, but jitter on a click must never dismiss the panel.
  return (
    x > 8 && x + Math.min(1800, Math.max(-1800, velocity)) * 0.17 > width * 0.4
  );
}

export type Box = { left: number; right: number };
function center(slot: Box) {
  return (slot.left + slot.right) / 2;
}

// Interpolate the two edges separately so differently sized labels do not
// cause a jump on the boundary. The caps remain inside the control.
export function scrubBox(track: Box[], x: number): Box {
  if (x <= center(track[0])) return track[0];
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1],
      b = track[i];
    if (x > center(b)) continue;
    const t = (x - center(a)) / (center(b) - center(a));
    const stretch = 3 * Math.sin(Math.PI * t);
    return {
      left: a.left + (b.left - a.left) * t - stretch,
      right: a.right + (b.right - a.right) * t + stretch,
    };
  }
  return track[track.length - 1];
}
