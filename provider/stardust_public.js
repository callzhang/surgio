'use strict';

const requiredEnv = require('../lib/required-env');

const hostname = requiredEnv('STARDUST_PUBLIC_HOST');
const uuid = requiredEnv('STARDUST_PUBLIC_UUID');

module.exports = {
  type: 'custom',
  nodeList: [
    {
      nodeName: '🇺🇸 stardust-gpu4-cf-xhttp',
      type: 'vless',
      hostname,
      port: 443,
      method: 'none',
      uuid,
      network: 'xhttp',
      tls: true,
      sni: hostname,
      clientFingerprint: 'chrome',
      udpRelay: false,
      xhttpOpts: {
        path: requiredEnv('STARDUST_XHTTP_PATH'),
        mode: 'packet-up',
      },
      clashConfig: { enableVless: true, clashCore: 'clash.meta' },
    },
    {
      nodeName: '🇺🇸 stardust-gpu4-cf-ws',
      type: 'vless',
      hostname,
      port: 443,
      method: 'none',
      uuid,
      network: 'ws',
      tls: true,
      sni: hostname,
      clientFingerprint: 'chrome',
      udpRelay: false,
      wsOpts: {
        path: requiredEnv('STARDUST_WS_PATH'),
        headers: { Host: hostname },
      },
      clashConfig: { enableVless: true, clashCore: 'clash.meta' },
    },
  ],
};
