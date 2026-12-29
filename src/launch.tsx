// The in-app mark uses the same geometry as the Windows app icon.
export function OrbitMark() {
  return (
    <svg viewBox="0 0 128 128" fill="none" aria-hidden="true">
      <rect width="128" height="128" rx="30" fill="#2051de" />
      <circle cx="64" cy="64" r="39" stroke="white" strokeWidth="10" />
      <circle cx="64" cy="64" r="13" fill="white" />
      <circle className="satellite" cx="92" cy="37" r="12" fill="#45ead5" />
    </svg>
  );
}
