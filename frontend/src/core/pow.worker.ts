import './subtleShim';
import { solvePow } from './pow';
import { errorMessage } from './utils';
import { translate } from '../i18n/translate.ts';

interface PowRequest {
  challenge: string;
  bits: number;
}

self.onmessage = async (event: MessageEvent<PowRequest>) => {
  const { challenge, bits } = event.data;
  try {
    const nonce = await solvePow(challenge, bits);
    self.postMessage({ nonce });
  } catch (err) {
    self.postMessage({
      error: errorMessage(err, translate('errors.powFailed')),
    });
  }
};
