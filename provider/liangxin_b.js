'use strict';

const { utils } = require('surgio');

module.exports = {
  url: 'https://liangxin.xyz/api/v1/liangxin?OwO=b95a49b691a1acfc351e761f3d47dc24',
  type: 'clash',
  requestUserAgent: 'clash-verge',
  udpRelay: true,
  addFlag: true,
  nodeFilter: utils.discardKeywords(['剩余流量', '套餐到期', '距离下次重置剩余']),
  tfo: true,
  renameNode: name => {
    return name + ' | 良心-b';
  },
};
