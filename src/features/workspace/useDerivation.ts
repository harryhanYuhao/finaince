'use client';

import { useWindowUi } from './window';

/** Effective derivation (resolved interval / auto step) of this window's chart. */
export function useDerivation() {
  return useWindowUi((w) => w.derivation);
}
