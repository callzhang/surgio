'use strict';
const requiredEnv = require('../lib/required-env');
const { utils } = require('surgio');

// Subscription URL is provided via IKUUU_SUBSCRIPTION_URL.

module.exports = {
  url: requiredEnv('IKUUU_SUBSCRIPTION_URL'),
  type: 'clash',
  // 定义所有的节点都支持 udpRelay
  udpRelay: true,
  // 添加国旗 emoji
  addFlag: true,
  // nodeFilter: utils.discardKeywords(['地址','流量','时间','Free','官网','回国','用户','设定','限速', '游戏','低速']),
  renameNode: name => {
    return name + ' | ikuuu';
  },
};
