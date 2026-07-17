'use strict';
const requiredEnv = require('../lib/required-env');

module.exports = {
  url: requiredEnv('LIANGXIN_SUBSCRIPTION_URL'),
  type: 'clash',
  requestUserAgent: 'clash.meta/1.19.13',
  renameNode: name => name + ' | liangxin',
};
