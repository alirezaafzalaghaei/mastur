import { apiRequest } from '../core/api';
import { applyConfigPatch, getConfig } from '../core/config';
import type { MasturConfig } from '../core/types';

let version = $state(0);
let inFlight: Promise<boolean> | null = null;

export const configStore = {
  get value(): MasturConfig {
    version;
    return getConfig();
  },
  refresh(): Promise<boolean> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const patch = await apiRequest<Record<string, unknown>>(
          'client_config',
          {},
          { method: 'GET' }
        );
        const changed = applyConfigPatch(patch);
        if (changed) version += 1;
        return changed;
      } catch {
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },
};
