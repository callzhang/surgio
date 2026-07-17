'use strict';

const requiredEnv = require('../lib/required-env');

module.exports = {
  url: requiredEnv('ECYDY_SUBSCRIPTION_URL'),
  type: 'clash',
  udpRelay: true,
  addFlag: true,
  requestUserAgent: 'clash.meta/1.19.13',
  renameNode: name => name + ' | ecydy',
};
