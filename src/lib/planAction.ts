/** Existing access remains visible even when new purchases are unavailable. */
export function planAction({ active, signedIn, neon }: {
  active: boolean;
  signedIn: boolean;
  neon: boolean;
}) {
  if (active) return "active";
  if (neon) return "unavailable";
  return signedIn ? "subscribe" : "sign-in";
}
