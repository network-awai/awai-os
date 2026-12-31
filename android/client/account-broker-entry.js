import { signHostAccount, signWnfsAccountAction } from '../../otehon/shell/src/identity/device.js';

try {
  const request = JSON.parse(window.AwaiAccountBroker.request());
  const proof = request.nonce ? await signHostAccount(request) : await signWnfsAccountAction(request.app, request.action);
  window.AwaiAccountBroker.complete(JSON.stringify(proof));
} catch (error) {
  // Home says that the link has ended instead of asking for something the person already did (AWAI-181).
  window.AwaiAccountBroker.complete(error?.message === 'session-expired' ? 'session-expired' : '');
}
