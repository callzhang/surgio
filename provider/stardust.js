'use strict';

const requiredEnv = require('../lib/required-env');

module.exports = {
  type: 'custom',
  nodeList: [
    {
      nodeName: '🇺🇸 stardust-gpu4-ts',
      type: 'shadowsocks',
      hostname: '100.93.145.69',
      port: 1080,
      method: '2022-blake3-aes-256-gcm',
      password: requiredEnv('STARDUST_PRIVATE_SS_PASSWORD'),
      clashConfig: { clashCore: 'clash.meta' },
      udpRelay: true,
    },
  ],
};
